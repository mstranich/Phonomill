import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ReferenceMedia, PLATFORM_ADAPTER, PlatformAdapter } from '../platform/platform.tokens';
import { MediaSessionService } from '../services/media-session.service';
import { LiveRecordingStore } from '../services/live-recording-store.service';
import { SpeechSessionService } from '../services/speech-session.service';
import { HomeComponent } from './home.component';

describe('HomeComponent (D1-D3 regressions)', () => {
  let component: HomeComponent;
  let speech: SpeechSessionService;
  let session: MediaSessionService;
  let store: LiveRecordingStore;
  let platform: PlatformAdapter;
  let router: Router;

  beforeEach(async () => {
    platform = {
      target: 'browser',
      openMedia: vi.fn().mockResolvedValue(null),
      getCaptureCapabilities: vi.fn().mockResolvedValue({ microphone: true, tabAudio: true }),
      save: vi.fn().mockResolvedValue(true),
    };
    await TestBed.configureTestingModule({
      imports: [HomeComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        { provide: PLATFORM_ADAPTER, useValue: platform },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(HomeComponent);
    component = fixture.componentInstance;
    speech = TestBed.inject(SpeechSessionService);
    session = TestBed.inject(MediaSessionService);
    store = TestBed.inject(LiveRecordingStore);
    router = TestBed.inject(Router);
    vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
  });

  it('D2: cancelling file picker does not cancel running transcription', async () => {
    speech.state.set('transcribing');
    const cancelSpy = vi.spyOn(speech, 'cancel');
    vi.mocked(platform.openMedia).mockResolvedValue(null);

    await component.openFile();
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  it('D3: openFile opens picker before calling stopLive when recording', async () => {
    const order: string[] = [];
    const file = new File([new Uint8Array(10)], 'a.wav', { type: 'audio/wav' });
    vi.mocked(platform.openMedia).mockImplementation(async () => {
      order.push('openMedia');
      return { source: 'file', name: 'a.wav', file };
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(speech, 'stopLive').mockImplementation(async () => {
      order.push('stopLive');
    });
    vi.spyOn(session, 'openLocalFile').mockImplementation(() => {});
    speech.state.set('recording');

    await component.openFile();
    expect(order).toEqual(['openMedia', 'stopLive']);
  });

  it('D1: finalizing awaits stopLive and never calls cancel across entry points', async () => {
    speech.state.set('finalizing');
    const stopSpy = vi.spyOn(speech, 'stopLive').mockResolvedValue();
    const cancelSpy = vi.spyOn(speech, 'cancel');
    vi.spyOn(session, 'openLocalFile').mockImplementation(() => {});
    vi.spyOn(session, 'openLiveSession').mockImplementation(() => {});
    vi.spyOn(session, 'openSavedDocument').mockImplementation(() => {});
    vi.spyOn(store, 'loadRecording').mockResolvedValue({
      key: 'k1',
      name: 'Saved',
      model: 'q4',
      language: 'auto',
      savedAt: 1,
      complete: true,
      words: [],
      speakers: ['Speaker 1'],
    });

    await component.startLive();
    await component.openSaved({
      key: 'k1',
      name: 'Saved',
      model: 'q4',
      language: 'auto',
      savedAt: 1,
      complete: true,
    });
    const file = new File([new Uint8Array(10)], 'b.wav', { type: 'audio/wav' });
    await component.onDrop({
      preventDefault: () => {},
      dataTransfer: { files: [file] },
    } as unknown as DragEvent);

    vi.mocked(platform.openMedia).mockResolvedValue({ source: 'file', name: 'b.wav', file });
    await component.openFile();

    expect(stopSpy).toHaveBeenCalledTimes(4);
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  it('openFile passes reference media to openReference', async () => {
    const media: ReferenceMedia = {
      source: 'reference',
      name: 'clip.mp3',
      ref: 'r1',
      url: '/api/media/r1',
      size: 100,
      video: false,
      release: vi.fn(),
    };
    vi.mocked(platform.openMedia).mockResolvedValue(media);
    const openReference = vi.spyOn(session, 'openReference');
    speech.state.set('idle');

    await component.openFile();
    expect(openReference).toHaveBeenCalledWith(media);
  });

  it('openFile releases a reference when the document switch is cancelled', async () => {
    const release = vi.fn();
    const media: ReferenceMedia = {
      source: 'reference',
      name: 'clip.mp3',
      ref: 'r1',
      url: '/api/media/r1',
      size: 100,
      video: false,
      release,
    };
    vi.mocked(platform.openMedia).mockResolvedValue(media);
    const openReference = vi.spyOn(session, 'openReference');
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    speech.state.set('recording');

    await component.openFile();
    expect(release).toHaveBeenCalledTimes(1);
    expect(openReference).not.toHaveBeenCalled();
  });

  it('openFile shows a message when opening rejects', async () => {
    vi.mocked(platform.openMedia).mockRejectedValue(new Error('boom'));
    await component.openFile();
    const state = component as unknown as { openError: () => string | null };
    expect(state.openError()).toBe('boom');
  });
});
