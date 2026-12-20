import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { PLATFORM_ADAPTER, PlatformAdapter } from '../platform/platform.tokens';
import { BatchClient, BatchJob } from '../services/batch-client.service';
import { BatchComponent } from './batch.component';

const job = (id: string, name: string, status: string): BatchJob => ({
  id,
  name,
  status,
  size: 100,
  duration: 10,
  done: 0,
  seconds: 0,
  note: '',
  skip: false,
});

describe('BatchComponent', () => {
  let component: BatchComponent;
  let fixture: { detectChanges: () => void; nativeElement: HTMLElement };
  let batch: BatchClient;
  let platform: PlatformAdapter;
  let element: HTMLElement;

  beforeEach(async () => {
    platform = {
      target: 'browser',
      openMedia: vi.fn().mockResolvedValue(null),
      getCaptureCapabilities: vi.fn().mockResolvedValue({ microphone: true, tabAudio: true }),
      save: vi.fn().mockResolvedValue(true),
    };
    const created = TestBed.configureTestingModule({
      imports: [BatchComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        { provide: PLATFORM_ADAPTER, useValue: platform },
      ],
    });
    batch = TestBed.inject(BatchClient);
    vi.spyOn(batch, 'refresh').mockImplementation(() => {});
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const f = created.createComponent(BatchComponent);
    component = f.componentInstance;
    element = f.nativeElement as HTMLElement;
    fixture = { detectChanges: () => f.detectChanges(), nativeElement: element };
    fixture.detectChanges();
  });

  const rows = (section: string) =>
    Array.from(element.querySelectorAll(`section[aria-label="${section}"] .row`));

  const setJobs = (jobs: BatchJob[]) => {
    batch.jobs.set(jobs);
    fixture.detectChanges();
  };

  it('splits active and finished into separate sections with the running job first', () => {
    setJobs([
      job('w', 'wait.wav', 'waiting'),
      job('r', 'run.wav', 'running'),
      job('d', 'done.wav', 'done'),
    ]);
    const active = rows('Active jobs');
    expect(active[0].textContent).toContain('run.wav');
    expect(active[1].textContent).toContain('wait.wav');
    expect(rows('Finished')[0].textContent).toContain('done.wav');
  });

  it('shows the empty state when nothing is queued', () => {
    setJobs([]);
    expect(element.textContent).toContain('Nothing queued');
  });

  it('pause and cancel act on waiting jobs', () => {
    setJobs([job('w', 'wait.wav', 'waiting')]);
    const pause = vi.spyOn(batch, 'pause').mockImplementation(() => {});
    const cancel = vi.spyOn(batch, 'cancel').mockImplementation(() => {});
    element.querySelector<HTMLButtonElement>('[aria-label="Pause"]')!.click();
    element.querySelector<HTMLButtonElement>('[aria-label="Cancel"]')!.click();
    expect(pause).toHaveBeenCalledWith('w');
    expect(cancel).toHaveBeenCalledWith('w');
  });

  it('retry and remove act on failed jobs in the finished section', () => {
    setJobs([job('f', 'fail.wav', 'failed')]);
    const retry = vi.spyOn(batch, 'retry').mockImplementation(() => {});
    const remove = vi.spyOn(batch, 'remove').mockImplementation(() => {});
    element.querySelector<HTMLButtonElement>('[aria-label="Retry"]')!.click();
    element.querySelector<HTMLButtonElement>('[aria-label="Remove"]')!.click();
    expect(retry).toHaveBeenCalledWith('f');
    expect(remove).toHaveBeenCalledWith('f');
  });

  it('replace and open act on done jobs', () => {
    setJobs([job('d', 'done.wav', 'done')]);
    const replace = vi.spyOn(batch, 'replace').mockImplementation(() => {});
    const open = vi
      .spyOn(batch, 'open')
      .mockResolvedValue({ ref: 'r', name: 'done.wav', size: 1, video: false, url: '/u' });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    element.querySelector<HTMLButtonElement>('[aria-label="Replace"]')!.click();
    expect(replace).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    element.querySelector<HTMLButtonElement>('[aria-label="Replace"]')!.click();
    element.querySelector<HTMLButtonElement>('[aria-label="Open in Editor"]')!.click();
    expect(replace).toHaveBeenCalledWith('d');
    expect(open).toHaveBeenCalledWith('d');
  });

  it('reorders a focused row with Alt+ArrowDown', () => {
    setJobs([job('a', 'a.wav', 'waiting'), job('b', 'b.wav', 'waiting')]);
    const reorder = vi.spyOn(batch, 'reorder').mockImplementation(() => {});
    rows('Active jobs')[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
    );
    expect(reorder).toHaveBeenCalledWith(['b', 'a']);
  });

  it('Alt+ArrowUp moves a row up', () => {
    setJobs([job('a', 'a.wav', 'waiting'), job('b', 'b.wav', 'waiting')]);
    const reorder = vi.spyOn(batch, 'reorder').mockImplementation(() => {});
    rows('Active jobs')[1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
    );
    expect(reorder).toHaveBeenCalledWith(['b', 'a']);
  });

  it('does not move the running job', () => {
    setJobs([job('r', 'run.wav', 'running'), job('w', 'wait.wav', 'waiting')]);
    const reorder = vi.spyOn(batch, 'reorder').mockImplementation(() => {});
    rows('Active jobs')[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }),
    );
    expect(reorder).not.toHaveBeenCalled();
  });

  it('browser without the bridge explains files come from the desktop app', async () => {
    (component as unknown as { addFiles: () => Promise<void> }).addFiles();
    await Promise.resolve();
    expect(batch.error()).toBe('Files are added from the desktop app.');
  });

  it('shows a progress percentage from duration and seconds', () => {
    setJobs([{ ...job('w', 'wait.wav', 'waiting'), duration: 100, seconds: 25 }]);
    expect(element.textContent).toContain('25%');
  });
});
