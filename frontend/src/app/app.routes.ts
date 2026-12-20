import { Routes } from '@angular/router';
import { BatchComponent } from './pages/batch.component';
import { ComingSoonComponent } from './pages/coming-soon.component';
import { EditorComponent } from './pages/editor.component';
import { HomeComponent } from './pages/home.component';
import { OnlineComponent } from './pages/online.component';
import { SettingsComponent } from './pages/settings.component';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' },
  { path: 'home', component: HomeComponent },
  { path: 'editor', component: EditorComponent },
  { path: 'online', component: OnlineComponent },
  {
    path: 'batch',
    component: BatchComponent,
    data: {
      title: 'Batch',
      description: 'Recoverable transcription queue for files and folders.',
    },
  },
  {
    path: 'folders',
    component: ComingSoonComponent,
    data: {
      title: 'Watch folders',
      description: 'Automatic rules per folder feeding the Batch queue.',
    },
  },
  {
    path: 'api',
    component: ComingSoonComponent,
    data: {
      title: 'API',
      description: 'Whisper-compatible external API access, port and startup settings.',
    },
  },
  { path: 'settings', component: SettingsComponent },
  { path: '**', redirectTo: 'home' },
];
