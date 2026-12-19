import { Routes } from '@angular/router';
import { ComingSoonComponent } from './pages/coming-soon.component';
import { EditorComponent } from './pages/editor.component';
import { HomeComponent } from './pages/home.component';
import { SettingsComponent } from './pages/settings.component';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' },
  { path: 'home', component: HomeComponent },
  { path: 'editor', component: EditorComponent },
  {
    path: 'online',
    component: ComingSoonComponent,
    data: {
      title: 'Online',
      card: '017',
      description: 'Podcasts, RSS, YouTube and Spotify links will be managed here.',
    },
  },
  {
    path: 'batch',
    component: ComingSoonComponent,
    data: {
      title: 'Batch',
      card: '013',
      description: 'Recoverable transcription queue for files and folders.',
    },
  },
  {
    path: 'folders',
    component: ComingSoonComponent,
    data: {
      title: 'Watch folders',
      card: '014',
      description: 'Automatic rules per folder feeding the Batch queue.',
    },
  },
  {
    path: 'api',
    component: ComingSoonComponent,
    data: {
      title: 'API',
      card: '015',
      description: 'Whisper-compatible external API access, port and startup settings.',
    },
  },
  { path: 'settings', component: SettingsComponent },
  { path: '**', redirectTo: 'home' },
];
