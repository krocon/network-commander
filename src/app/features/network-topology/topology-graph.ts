import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { Core, ElementDefinition, NodeSingular, StylesheetJson } from 'cytoscape';
import { SavedPosition, TopologyDeviceType } from '../../core/models/topology.models';
import { ThemeService } from '../../core/theme/theme.service';
import { GraphElement, LayoutNode, blockLayout, buildStyle, readColors } from './topology-logic';

/**
 * The topology canvas on Cytoscape.js (loaded lazily). It syncs elements by id, so positions and
 * zoom survive filter, grouping and scheme changes; new nodes without a saved position are laid
 * out next to the others. Keyboard users use the device list beside it.
 */
@Component({
  selector: 'app-topology-graph',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'img', '[attr.aria-label]': 'description()' },
  template: `
    <div #canvas class="canvas"></div>
    @if (failed()) {
      <p class="dim">
        Die Graph-Ansicht konnte nicht geladen werden. Die Geräteliste bleibt nutzbar.
      </p>
    }
  `,
  styles: `
    :host {
      display: block;
      position: relative;
      min-height: 240px;
    }
    .canvas {
      position: absolute;
      inset: 0;
    }
    p {
      position: absolute;
      inset: 0;
      margin: 0;
      display: grid;
      place-items: center;
    }
  `,
})
export class TopologyGraph {
  readonly elements = input.required<GraphElement[]>();
  readonly selectedKey = input<string | null>(null);
  readonly selectedEdgeId = input<string | null>(null);
  readonly focusTick = input(0);
  readonly description = input('Netzwerk-Topologie');

  readonly nodeSelected = output<string | null>();
  readonly edgeSelected = output<string>();
  readonly moved = output<SavedPosition[]>();

  private readonly theme = inject(ThemeService);
  private readonly canvas = viewChild.required<ElementRef<HTMLElement>>('canvas');
  private readonly cy = signal<Core | null>(null);
  protected readonly failed = signal(false);
  private firstLayout = true;

  constructor() {
    const destroy = inject(DestroyRef);
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    let observer: ResizeObserver | null = null;
    let disposed = false;
    destroy.onDestroy(() => {
      disposed = true;
      observer?.disconnect();
      this.cy()?.destroy();
    });

    effect(() => {
      const container = this.canvas().nativeElement;
      if (untracked(this.cy) || this.failed()) return;
      import('cytoscape')
        .then(({ default: cytoscape }) => {
          if (disposed) return;
          const cy = cytoscape({
            container,
            elements: [],
            style: this.style(),
            minZoom: 0.1,
            maxZoom: 4,
            wheelSensitivity: 0.3,
            boxSelectionEnabled: false,
            selectionType: 'single',
          });
          cy.on('tap', 'node', (e) => {
            const n = e.target as NodeSingular;
            if (!n.data('isGroup')) this.nodeSelected.emit(n.id());
          });
          cy.on('tap', 'edge', (e) => this.edgeSelected.emit(e.target.id()));
          cy.on('tap', (e) => {
            if (e.target === cy) this.nodeSelected.emit(null);
          });
          cy.on('dragfree', 'node', (e) => {
            const n = e.target as NodeSingular;
            const moved = n.isParent() ? n.descendants().nodes() : n.nodes();
            this.moved.emit(
              moved
                .filter((x: NodeSingular) => !x.isParent())
                .map((x: NodeSingular) => ({
                  nodeKey: x.id(),
                  x: Math.round(x.position('x') * 10) / 10,
                  y: Math.round(x.position('y') * 10) / 10,
                  locked: false,
                })),
            );
          });
          if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(() => cy.resize());
            observer.observe(host);
          }
          this.cy.set(cy);
        })
        .catch((e) => {
          console.warn('cytoscape could not be loaded', e);
          this.failed.set(true);
        });
    });

    // elements: add, remove, update by id
    effect(() => {
      const cy = this.cy();
      const elements = this.elements();
      if (cy) untracked(() => this.sync(cy, elements));
    });

    // scheme change: new stylesheet, positions and zoom stay
    effect(() => {
      this.theme.applied();
      const cy = this.cy();
      if (cy) cy.style(this.style());
    });

    effect(() => {
      const cy = this.cy();
      const key = this.selectedKey();
      const edge = this.selectedEdgeId();
      if (!cy) return;
      cy.$(':selected').unselect();
      if (key) cy.getElementById(key).select();
      if (edge) cy.getElementById(edge).select();
    });

    effect(() => {
      this.focusTick();
      const cy = this.cy();
      const key = untracked(this.selectedKey);
      if (!cy || !key) return;
      const n = cy.getElementById(key);
      if (n.nonempty()) {
        cy.animate({ center: { eles: n }, zoom: Math.max(cy.zoom(), 1.2) }, { duration: 250 });
      }
    });
  }

  private style(): StylesheetJson {
    return buildStyle(readColors(getComputedStyle(document.documentElement))) as StylesheetJson;
  }

  private sync(cy: Core, elements: GraphElement[]): void {
    const wanted = new Map(elements.map((e) => [String(e.data['id']), e]));
    const unplaced: string[] = [];
    cy.batch(() => {
      cy.elements().forEach((ele) => {
        if (!wanted.has(ele.id())) cy.remove(ele);
      });
      // parents first, so children can move into them
      const ordered = [...elements].sort(
        (a, b) => Number(!!b.data['isGroup']) - Number(!!a.data['isGroup']),
      );
      for (const e of ordered) {
        const id = String(e.data['id']);
        const leaf = e.group === 'nodes' && !e.data['isGroup'];
        const existing = cy.getElementById(id);
        if (existing.empty()) {
          cy.add(toDefinition(e));
          if (leaf && !e.position) unplaced.push(id);
          continue;
        }
        if (leaf) {
          const parent = (e.data['parent'] as string | null) ?? null;
          const parents = (existing as NodeSingular).parent();
          const current = parents.nonempty() ? parents.first().id() : null;
          if (parent !== current) {
            (existing as NodeSingular).move({ parent });
            // a node the user never moved follows its new group
            if (!e.position) unplaced.push(id);
          }
        }
        const rest = { ...e.data };
        delete rest['parent'];
        existing.data(rest);
      }
    });
    if (unplaced.length > 0) this.place(cy, unplaced, elements);
    if (this.firstLayout && cy.nodes().nonempty()) {
      this.firstLayout = false;
      cy.fit(undefined, 40);
    }
  }

  /** Lays out `ids` in group blocks, right of the nodes that keep their place. */
  private place(cy: Core, ids: string[], elements: GraphElement[]): void {
    const set = new Set(ids);
    const placed = cy.nodes().filter((n) => !n.isParent() && !set.has(n.id()));
    const bb = placed.nonempty() ? placed.boundingBox() : null;
    const origin = bb ? { x: bb.x2 + 200, y: bb.y1 } : { x: 0, y: 0 };
    const nodes: LayoutNode[] = [];
    const edges: { source: string; target: string }[] = [];
    for (const e of elements) {
      if (e.group === 'edges') {
        edges.push({ source: String(e.data['source']), target: String(e.data['target']) });
      } else if (set.has(String(e.data['id']))) {
        nodes.push({
          id: String(e.data['id']),
          group: (e.data['parent'] as string | null) ?? null,
          type: e.data['type'] as TopologyDeviceType,
          label: String(e.data['label']),
        });
      }
    }
    const positions = blockLayout(nodes, edges, origin);
    cy.batch(() => {
      for (const [id, p] of positions) cy.getElementById(id).position(p);
    });
  }

  zoomBy(factor: number): void {
    const cy = this.cy();
    if (!cy) return;
    cy.zoom({
      level: Math.min(4, Math.max(0.1, cy.zoom() * factor)),
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    });
  }

  fit(): void {
    this.cy()?.fit(undefined, 40);
  }

  /** Lays out all nodes anew. */
  relayout(): void {
    const cy = this.cy();
    if (!cy) return;
    const ids = cy
      .nodes()
      .filter((n) => !n.isParent())
      .map((n) => n.id());
    this.place(cy, ids, this.elements());
    cy.fit(undefined, 40);
  }

  /** The canvas as PNG (data URL), for reports. */
  png(): string | null {
    const cy = this.cy();
    return cy
      ? cy.png({
          full: true,
          scale: 2,
          bg: readColors(getComputedStyle(document.documentElement)).panel,
        })
      : null;
  }
}

function toDefinition(e: GraphElement): ElementDefinition {
  const data: Record<string, unknown> = { ...e.data };
  if (data['parent'] === null) delete data['parent'];
  return {
    group: e.group,
    data: data as ElementDefinition['data'],
    position: e.position ? { ...e.position } : undefined,
  };
}
