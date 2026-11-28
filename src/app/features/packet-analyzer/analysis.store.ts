import { Injectable, inject, signal } from '@angular/core';
import { BackendApi } from '../../core/api/backend-api';
import { toAppError } from '../../core/errors/app-error';
import {
  ConversationRow,
  EndpointRow,
  ExpertEntry,
  HierarchyNode,
  IoPoint,
  LengthBucket,
  StatsLayer,
  TcpConversationStats,
  TcpStreamContent,
  TcpStreamGraphData,
  TrafficSummary,
} from '../../core/models/capture.models';
import { CaptureStore } from './capture.store';

/** A result that is loading, failed or there. */
export interface Loaded<T> {
  readonly loading: boolean;
  readonly error: string | null;
  readonly value: T | null;
}

const EMPTY: Loaded<never> = { loading: false, error: null, value: null };

/**
 * Statistics and TCP analysis of the open capture: computed by TShark in the backend when a tab is
 * opened (and cached there per filter); an answer for another capture or filter is dropped.
 */
@Injectable({ providedIn: 'root' })
export class AnalysisStore {
  private readonly api = inject(BackendApi);
  private readonly capture = inject(CaptureStore);

  readonly traffic = signal<Loaded<TrafficSummary>>(EMPTY);
  readonly hierarchy = signal<Loaded<HierarchyNode[]>>(EMPTY);
  readonly endpoints = signal<Loaded<EndpointRow[]>>(EMPTY);
  readonly conversations = signal<Loaded<ConversationRow[]>>(EMPTY);
  readonly io = signal<Loaded<IoPoint[]>>(EMPTY);
  readonly lengths = signal<Loaded<LengthBucket[]>>(EMPTY);
  readonly expert = signal<Loaded<ExpertEntry[]>>(EMPTY);
  readonly tcpStreams = signal<Loaded<TcpConversationStats[]>>(EMPTY);
  readonly tcpGraph = signal<Loaded<TcpStreamGraphData>>(EMPTY);
  readonly followed = signal<Loaded<TcpStreamContent>>(EMPTY);

  private async load<T>(
    target: ReturnType<typeof signal<Loaded<T>>>,
    work: (id: number, filter: string) => Promise<T>,
  ): Promise<void> {
    const id = this.capture.activeId();
    if (id === null) return;
    const filter = this.capture.displayFilter();
    target.set({ loading: true, error: null, value: null });
    try {
      const value = await work(id, filter);
      if (this.capture.activeId() === id && this.capture.displayFilter() === filter) {
        target.set({ loading: false, error: null, value });
      }
    } catch (e) {
      if (this.capture.activeId() === id) {
        target.set({ loading: false, error: toAppError(e).message, value: null });
      }
    }
  }

  loadTraffic = () => this.load(this.traffic, (id) => this.api.captureTrafficSummary(id));
  loadHierarchy = () =>
    this.load(this.hierarchy, (id, f) => this.api.captureProtocolHierarchy(id, f));
  loadEndpoints = (layer: StatsLayer) =>
    this.load(this.endpoints, (id, f) => this.api.captureEndpoints(id, layer, f));
  loadConversations = (layer: StatsLayer) =>
    this.load(this.conversations, (id, f) => this.api.captureConversations(id, layer, f));
  loadIo = (interval: number) =>
    this.load(this.io, (id, f) => this.api.captureIoGraph(id, interval, f));
  loadLengths = () => this.load(this.lengths, (id, f) => this.api.capturePacketLengths(id, f));
  loadExpert = () => this.load(this.expert, (id, f) => this.api.captureExpertInfo(id, f));
  loadTcpStreams = () => this.load(this.tcpStreams, (id) => this.api.captureTcpStreams(id));
  loadTcpGraph = (stream: number) =>
    this.load(this.tcpGraph, (id) => this.api.captureTcpGraph(id, stream));
  follow = (stream: number) =>
    this.load(this.followed, (id) => this.api.captureFollowTcpStream(id, stream));
}
