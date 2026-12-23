import { TestBed } from '@angular/core/testing';
import { PLATFORM_ADAPTER, PlatformAdapter } from '../platform/platform.tokens';
import { WatchFoldersComponent } from './watch-folders.component';
import { WatchClientService, WatchRule } from '../services/watch-client.service';

const SAMPLE_RULES: WatchRule[] = [
  {
    id: 'r1',
    path: 'D:\\Media\\Lectures',
    enabled: true,
    extensions: ['.mp4', '.mkv'],
    recursive: true,
    profile: {},
    formats: ['srt', 'project'],
    output_mode: 'beside',
    output_dir: null,
    include_existing: false,
    status: 'watching',
    syncing_count: 1,
    error: null,
  },
  {
    id: 'r2',
    path: 'E:\\Recorder',
    enabled: true,
    extensions: 'all',
    recursive: false,
    profile: {},
    formats: ['srt', 'project'],
    output_mode: 'beside',
    output_dir: null,
    include_existing: false,
    status: 'disconnected',
    syncing_count: 0,
    error: 'The drive is not connected. Watching continues when it returns.',
  },
];

describe('WatchFoldersComponent', () => {
  it('renders read-only monitoring view in browser WebUI', async () => {
    const browserAdapter: PlatformAdapter = {
      target: 'browser',
      openMedia: async () => null,
      getCaptureCapabilities: async () => ({ microphone: true, tabAudio: false }),
      save: async () => false,
    };

    const mockClient = {
      rules: () => SAMPLE_RULES,
      loading: () => false,
      error: () => null,
      list: async () => SAMPLE_RULES,
      create: async () => SAMPLE_RULES[0],
      update: async () => SAMPLE_RULES[0],
      remove: async () => {},
    };

    await TestBed.configureTestingModule({
      imports: [WatchFoldersComponent],
      providers: [
        { provide: PLATFORM_ADAPTER, useValue: browserAdapter },
        { provide: WatchClientService, useValue: mockClient },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(WatchFoldersComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Read-only in the browser');
    expect(el.textContent).toContain('D:\\Media\\Lectures');
    expect(el.textContent).toContain('Watching');
    expect(el.textContent).toContain('Disconnected');
    expect(el.textContent).not.toContain('Add folder');
    expect(el.textContent).not.toContain('Edit');
  });

  it('renders watched folders and states in desktop mode', async () => {
    const desktopAdapter: PlatformAdapter = {
      target: 'desktop',
      openMedia: async () => null,
      getCaptureCapabilities: async () => ({ microphone: true, tabAudio: false }),
      save: async () => false,
      pickWatchFolder: async () => 'D:\\Media\\New',
    };

    const mockClient = {
      rules: () => SAMPLE_RULES,
      loading: () => false,
      error: () => null,
      list: async () => SAMPLE_RULES,
      create: async () => SAMPLE_RULES[0],
      update: async () => SAMPLE_RULES[0],
      remove: async () => {},
    };

    await TestBed.configureTestingModule({
      imports: [WatchFoldersComponent],
      providers: [
        { provide: PLATFORM_ADAPTER, useValue: desktopAdapter },
        { provide: WatchClientService, useValue: mockClient },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(WatchFoldersComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.textContent).toContain('Add folder');
    expect(el.textContent).toContain('D:\\Media\\Lectures');
    expect(el.textContent).toContain('1 file still syncing');
    expect(el.textContent).toContain('E:\\Recorder');
    expect(el.textContent).toContain('The drive is not connected.');
  });
});
