import { inject } from '@angular/core';
import { Routes } from '@angular/router';
import { I18n } from './core/i18n/i18n.service';
import { LanPage } from './features/lan/lan.page';

/** The device list is the app; the settings are a second, lazy page. */
export const routes: Routes = [
  { path: '', pathMatch: 'full', component: LanPage, title: 'Network Commander' },
  {
    path: 'settings',
    title: () => `${inject(I18n).t().titles.settings} – Network Commander`,
    loadComponent: () => import('./features/settings/settings.page').then((m) => m.SettingsPage),
  },
  { path: '**', redirectTo: '' },
];
