import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { EngineClient } from './engine-client.service';

describe('EngineClient', () => {
  let service: EngineClient;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(EngineClient);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  it('refreshes full engine status after load (B4)', async () => {
    const loadPromise = service.load({
      model: 'large-q4',
      gpu: true,
      half: true,
      decoderGpu: true,
      idleSeconds: 600,
    });

    const loadReq = http.expectOne('/api/load');
    expect(loadReq.request.method).toBe('POST');
    expect(loadReq.request.body.gpu).toBe(true);
    loadReq.flush({ model: 'large-q4' });

    await Promise.resolve();
    const engineReq = http.expectOne('/api/engine');
    const usageReq = http.expectOne('/api/usage');
    engineReq.flush({
      selected: { model: 'large-q4', gpu: true, half: true, decoderGpu: true },
      idleSeconds: 600,
      jobs: 0,
      unloading: false,
      pid: 123,
      rss: 1000,
      vram: 2000,
      loading: false,
      loaded: { model: 'large-q4', gpu: true, half: true, decoderGpu: true },
    });
    usageReq.flush({
      gpu: 'Test GPU',
      gpuBytes: 2000,
      gpuPeakBytes: 2000,
      wasmBytes: null,
      rss: 1000,
      modelBusy: 0,
    });

    const ok = await loadPromise;
    expect(ok).toBe(true);
    expect(service.activeSpeechOptions().model).toBe('large-q4');
    expect(service.activeSpeechOptions().gpu).toBe(true);
  });
});
