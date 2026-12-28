import numpy as np

SAMPLE_RATE = 16000
N_FFT = 512
WIN = 400
HOP = 160
N_MELS = 128
N_BINS = N_FFT // 2 + 1
WIN_OFF = (N_FFT - WIN) // 2  # 56
PREEMPH = 0.97
LOG_GUARD = float(2**-24)
EPS = 1e-5

_HANN = (0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(WIN, dtype=np.float64) / (WIN - 1))).astype(
    np.float64
)


def log_mel(audio: np.ndarray, mel_filters: np.ndarray) -> np.ndarray:
    a = np.asarray(audio, dtype=np.float32)
    t_len = a.shape[0]
    frames = t_len // HOP
    if frames < 2:
        raise ValueError("Audio too short")

    x = np.empty(t_len, dtype=np.float32)
    x[0] = a[0]
    x[1:] = a[1:] - PREEMPH * a[:-1]

    pad = N_FFT // 2 - WIN_OFF  # 200
    x_pad = np.pad(x.astype(np.float64), (pad, pad + WIN), mode="constant")

    idx = np.arange(frames)[:, None] * HOP + np.arange(WIN)[None, :]
    windowed = x_pad[idx] * _HANN[None, :]

    buf = np.zeros((frames, N_FFT), dtype=np.float64)
    buf[:, WIN_OFF : WIN_OFF + WIN] = windowed

    spec = np.fft.rfft(buf, n=N_FFT, axis=1)
    power = spec.real * spec.real + spec.imag * spec.imag

    mel = power @ mel_filters.T
    log_m = np.log(mel + LOG_GUARD)

    mean = log_m.mean(axis=0, keepdims=True)
    var = ((log_m - mean) ** 2).sum(axis=0, keepdims=True) / (frames - 1)
    norm = (log_m - mean) / (np.sqrt(var) + EPS)
    return norm.astype(np.float32)[None, :, :]
