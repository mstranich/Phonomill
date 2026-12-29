import { Routes } from '@angular/router';
import { ApiComponent } from './pages/api.component';
import { BatchComponent } from './pages/batch.component';
import { EditorComponent } from './pages/editor.component';
import { HomeComponent } from './pages/home.component';
import { ModelsComponent } from './pages/models.component';
import { OnlineComponent } from './pages/online.component';
import { SettingsComponent } from './pages/settings.component';
import { TtsGenComponent } from './pages/tts-gen.component';
import { WatchFoldersComponent } from './pages/watch-folders.component';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' },
  { path: 'home', component: HomeComponent },
  { path: 'editor', component: EditorComponent },
  { path: 'tts', component: TtsGenComponent },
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
    component: WatchFoldersComponent,
    data: {
      title: 'Watch folders',
      description: 'Automatic rules per folder feeding the Batch queue.',
    },
  },
  { path: 'api', component: ApiComponent },
  { path: 'settings', component: SettingsComponent },
  { path: 'settings/models', component: ModelsComponent },
  { path: '**', redirectTo: 'home' },
];
