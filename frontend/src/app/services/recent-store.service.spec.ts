import { TestBed } from '@angular/core/testing';
import { PLATFORM_ADAPTER } from '../platform/platform.tokens';
import { RecentItem, RecentStoreService, isLocalHostname } from './recent-store.service';

describe('RecentStoreService', () => {
  it('recognizes local hostnames', () => {
    expect(isLocalHostname('localhost')).toBe(true);
    expect(isLocalHostname('127.0.0.1')).toBe(true);
    expect(isLocalHostname('[::1]')).toBe(true);
    expect(isLocalHostname('192.168.1.25')).toBe(false);
    expect(isLocalHostname('phonomill.local')).toBe(false);
  });

  it('loads and removes items via /api/recent in desktop mode', async () => {
    const sample: RecentItem = {
      id: 'abc123',
      name: 'demo.wav',
      durationSec: 45,
      openedAt: 1000,
      complete: true,
      speakerCount: 1,
      mediaExists: true,
      projectExists: true,
    };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [sample] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ removed: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    TestBed.configureTestingModule({
      providers: [
        {
          provide: PLATFORM_ADAPTER,
          useValue: { target: 'desktop' },
        },
      ],
    });
    const service = TestBed.inject(RecentStoreService);
    await service.refresh();
    expect(service.items()).toEqual([sample]);

    const removed = await service.remove(sample);
    expect(removed).toBe(true);
    expect(service.items()).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    fetchSpy.mockRestore();
  });
});
