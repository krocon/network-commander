import { Routes } from '@angular/router';
import { NAV_ITEMS } from './core/navigation/nav-items';

/** Pages of the modules that work; every other module shows its status page. All lazy. */
const PAGES: Readonly<Record<string, Routes[number]['loadComponent']>> = {
  dashboard: () => import('./features/dashboard/dashboard.page').then((m) => m.DashboardPage),
  'packet-analyzer': () =>
    import('./features/packet-analyzer/packet-analyzer.page').then((m) => m.PacketAnalyzerPage),
  'network-scanner': () =>
    import('./features/network-scanner/network-scanner.page').then((m) => m.NetworkScannerPage),
  monitoring: () => import('./features/monitoring/monitoring.page').then((m) => m.MonitoringPage),
  reports: () => import('./features/reports/reports.page').then((m) => m.ReportsPage),
  'network-topology': () =>
    import('./features/network-topology/network-topology.page').then((m) => m.NetworkTopologyPage),
  'speed-test': () => import('./features/speed-test/speed-test.page').then((m) => m.SpeedTestPage),
  integrations: () =>
    import('./features/integrations/integrations.page').then((m) => m.IntegrationsPage),
  settings: () => import('./features/settings/settings.page').then((m) => m.SettingsPage),
};

const moduleStatus = () =>
  import('./features/module-status/module-status.page').then((m) => m.ModuleStatusPage);

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
  ...NAV_ITEMS.map((item) => ({
    path: item.path,
    title: `${item.label} – Network Commander`,
    loadComponent: PAGES[item.id] ?? moduleStatus,
    data: { module: item.id },
  })),
  { path: '**', redirectTo: 'dashboard' },
];
