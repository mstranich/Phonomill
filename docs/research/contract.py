"""Check shipped graphs and experimental control prefixes on Spanish synthetic speech."""

import base64
from unittest.mock import patch

from .cpu import configure, e, np, save
from .voices import mix, read


def graph(s):
    return {
        k: {x.name: [x.type, x.shape] for x in items}
        for k, items in [("inputs", s.get_inputs()), ("outputs", s.get_outputs())]
    }


def forced(m, a, text):
    feats = e.log_mel(a, e.MEL)
    ts, wb = m.encoder.run(["h_ts", "h_wb"], {"features": feats})
    target = e.align_worker("targets", text, [], "es")
    arrays = m.align.run(
        ["ctc", "boundary"],
        {"features": feats, "h_ts": ts, "h_wb": wb, "labels": np.asarray(target["labels"], np.int64)},
    )
    return e.align_worker(
        "words", target, *(base64.b64encode(x.tobytes()).decode() for x in arrays), feats.shape[1]
    )


def trial(m, a, mode, lang, control=None):
    ids = []
    prefix = []
    decoder = m.decoder.run

    def observe(names, feed):
        if not ids:
            if control:
                # Experimental replacement of the mode token, fixed prefix length.
                feed["input_ids"][0, -2] = e.TOK["ids"]["<|" + control + "|>"]
            prefix.extend(feed["input_ids"][0].tolist())
        result = decoder(names, feed)
        ids.append(int(result[m.names.index("logits")].argmax()))
        return result

    with patch.object(m.decoder, "run", observe):
        r = m.run(a, lang, mode, False)
    return {
        "prefix": [e.TOK["vocab"][i] for i in prefix],
        "text": r["text"],
        "language": r["language"],
        "special": [e.TOK["vocab"][i] for i in ids if i in e.SPECIAL],
        "capped": r["capped"],
        "looped": r["looped"],
    }


def run():
    out = {}
    for key in ["q4", "large-q4"]:
        m = e.Speech(key, False, False, False)
        a = read(0)
        info = {name: graph(getattr(m, name)) for name in ["encoder", "decoder", "align"]}
        info["voice"] = graph(e.session(e.MODELS / "voice/voice.onnx", False))
        for mode in ["clean", "verbatim"]:
            info[mode] = trial(m, a, mode, "es")
        info["auto"] = trial(m, a, "verbatim", None)
        with patch.dict(e.TOK["ids"], {"<|pnc|>": e.TOK["ids"]["<|nopnc|>"]}):
            info["nopnc"] = trial(m, a, "verbatim", "es")
        pair, _ = mix([0, 1])
        info["pair"] = trial(m, pair, "verbatim", "es")
        info["diarize"] = trial(m, pair, "verbatim", "es", "diarize")
        info["forced"] = forced(m, read(1), "La factura se genera cuando recibimos el pago del cliente.")
        info["wrong"] = forced(m, read(1), "Un elefante camina por el bosque.")
        feats = e.log_mel(a, e.MEL)
        try:
            m.encoder.run(["cross_k"], {"features": np.repeat(feats, 2, axis=0)})
        except e.ort.capi.onnxruntime_pybind11_state.InvalidArgument as exc:
            assert "INVALID_ARGUMENT" in str(exc) and "Expected: 1" in str(exc)
            info["batch_2"] = str(exc)
        else:
            raise AssertionError("New batch support")
        info["frames_by_seconds"] = {}
        for seconds in [35, 36, 40]:
            features = e.log_mel(np.resize(a, seconds * 16000), e.MEL)
            enc = m.encoder.run(["cross_k"], {"features": features})[0]
            info["frames_by_seconds"][seconds] = [features.shape[1], enc.shape[2]]
        out[key] = info
        del m
    save("contract", out)


if __name__ == "__main__":
    with configure(4):
        run()
