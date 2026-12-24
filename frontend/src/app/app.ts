import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { CloseDialogComponent } from './components/close-dialog.component';
import { FolderPickerDialogComponent } from './components/folder-picker-dialog.component';
import { ModelDialogComponent } from './components/model-dialog.component';
import { StatusBarComponent } from './components/status-bar.component';
import { EngineClient } from './services/engine-client.service';
import { MediaSessionService } from './services/media-session.service';
import { SpeechSessionService } from './services/speech-session.service';

@Component({
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    StatusBarComponent,
    ModelDialogComponent,
    FolderPickerDialogComponent,
    CloseDialogComponent,
  ],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App implements OnInit {
  private readonly engine = inject(EngineClient);
  private readonly mediaSession = inject(MediaSessionService);
  private readonly speech = inject(SpeechSessionService);
  protected readonly hasActiveDocument = this.mediaSession.hasActiveDocument;
  protected readonly isRecording = this.speech.recording;
  protected readonly menuOpen = signal(false);

  ngOnInit(): void {
    this.engine.startPolling();
  }

  protected toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  protected closeMenu(): void {
    this.menuOpen.set(false);
  }
}
