"""Python host for the pinned Bergamot 0.4.9 WebAssembly module."""

import gzip
import hashlib
import struct
import threading
import time
import weakref

import wasmtime as wasm

from . import catalog

CONFIG = """
beam-size: 1
normalize: 1.0
word-penalty: 0
cpu-threads: 0
gemm-precision: int8shiftAlphaAll
skip-cost: true
alignment: soft
quiet: true
quiet-translation: true
max-length-break: 128
mini-batch-words: 1024
workspace: 128
max-length-factor: 2.0
"""


class Runtime:
    """Resolve Embind method invokers during module initialization."""

    def __init__(self):
        code = (catalog.MODELS / "rt/runtime.wasm").read_bytes()
        if hashlib.sha256(code).hexdigest() != catalog.FILES["rt"]["runtime.wasm"]["sha256"]:
            raise ValueError("Invalid translation runtime. Reinstall rt.")
        self.store = wasm.Store()
        module = wasm.Module(self.store.engine, code)
        self.classes = {}
        self.methods = {}
        self.models = {}
        imports = []
        for item in module.imports:
            if item.name == "memory":
                self.memory = wasm.Memory(self.store, item.type)
                imports.append(self.memory)
            else:
                imports.append(wasm.Func(self.store, item.type, self.callback(item.name)))
        self.exports = wasm.Instance(self.store, module, imports).exports(self.store)
        self.table = self.exports["__indirect_function_table"]
        self.exports["__wasm_call_ctors"](self.store)
        config = self.call("BlockingServiceConfig")
        self.call("BlockingServiceConfig.cacheSize", config, 0)
        self.service = self.call("BlockingService", config)
        self.call("BlockingServiceConfig.delete", config)
        self.service_ptr = self.indirect(self.methods["BlockingService.ptr"], self.service)

    def indirect(self, index, *args):
        return self.table.get(self.store, index)(self.store, *args)

    def call(self, name, *args):
        fn, *prefix = self.methods[name]
        return self.indirect(fn, *prefix, *args)

    def callback(self, name):
        host = weakref.proxy(self)
        return lambda *args: host.dispatch(name, args)

    def name(self, p):
        return bytes(self.memory.read(self.store, p, p + 128)).split(b"\0")[0].decode()

    def read(self, p, n=1):
        return struct.unpack("<" + "I" * n, self.memory.read(self.store, p, p + 4 * n))

    def dispatch(self, name, a):
        # Embind registers (invoker, context) pairs. The invoker takes the
        # context before any wire arguments. Class destructors take a pointer.
        if name == "_embind_register_class":
            cls = self.classes[a[0]] = self.name(a[10])
            self.methods[cls + ".delete"] = (a[12],)
        elif name == "_embind_register_class_constructor":
            self.methods[self.classes[a[0]]] = a[4:6]
        elif name == "_embind_register_class_function":
            self.methods[self.classes[a[0]] + "." + self.name(a[1])] = a[5:7]
        elif name == "_embind_register_smart_ptr":
            self.methods[self.name(a[2]) + ".ptr"] = a[5]
        elif name == "_embind_register_value_object":
            cls = self.classes[a[0]] = self.name(a[1])
            self.methods[cls] = (a[3],)
            self.methods[cls + ".delete"] = (a[5],)
        elif name == "_embind_register_value_object_field":
            self.methods[self.classes[a[0]] + "." + self.name(a[1])] = (a[8], a[9])
        elif name.startswith("_embind_") or name in (
            "_emval_decref",
            "_emval_incref",
            "_tzset_js",
            "_localtime_js",
        ):
            return None
        elif name == "_emval_take_value":
            # Views and Response copies travel through temporary stack slots.
            # Read the value before returning control to WebAssembly.
            if self.classes.get(a[0]) == "Response":
                return self.read(a[1])[0]
            self.view = self.read(a[1], 2)
            return 1
        elif name.startswith("int8_"):
            export = "int8" + "".join(w.capitalize() for w in name.split("_")[1:]) + "Fallback"
            return self.exports[export](self.store, *a)
        elif name == "emscripten_resize_heap":
            if a[0] <= 0:
                return 0
            pages = (a[0] + 65535) // 65536
            size = self.memory.size(self.store)
            if pages > size:
                self.memory.grow(self.store, min(32768, max(pages, size + size // 5)) - size)
            return 1
        elif name == "emscripten_memcpy_big":
            dest, src, size = a
            self.memory.write(self.store, self.memory.read(self.store, src, src + size), dest)
            return dest
        elif name == "_emscripten_date_now":
            return time.time() * 1000
        elif name == "emscripten_get_now":
            return time.perf_counter() * 1000
        elif name == "_emscripten_get_now_is_monotonic":
            return 1
        elif name == "emscripten_get_heap_max":
            return -2147483648
        elif name == "environ_sizes_get":
            for ptr in a:
                self.memory.write(self.store, bytes(4), ptr)
            return 0
        elif name == "environ_get":
            return 0
        elif name == "fd_write":
            _, vec, count, out = a
            total = 0
            for i in range(count):
                _, n = self.read(vec + 8 * i, 2)
                total += n
            self.memory.write(self.store, struct.pack("<I", total), out)
            return 0
        elif name.startswith("__syscall_"):
            return -2
        else:
            raise RuntimeError(f"Bergamot failed in {name} {a}")

    def string(self, text):
        data = text.encode()
        p = self.exports["malloc"](self.store, len(data) + 5)
        self.memory.write(self.store, struct.pack("<I", len(data)) + data + b"\0", p)
        return p

    def model(self, key):
        if key in self.models:
            return self.models[key]
        files = catalog.TRANSLATIONS[key]

        def load(role, alignment=64):
            if role not in files:
                return 0
            with gzip.open(catalog.MODELS / key / files[role]["path"]) as f:
                data = f.read()
            obj = self.call("AlignedMemory", len(data), alignment)
            self.call("AlignedMemory.getByteArrayView", obj)
            n, ptr = self.view
            if n != len(data):
                raise RuntimeError("Invalid model buffer size")
            self.memory.write(self.store, data, ptr)
            return obj

        vocabs = self.call("AlignedMemoryList")
        for v in ["vocab"] if "vocab" in files else ["srcVocab", "trgVocab"]:
            self.call("AlignedMemoryList.push_back", vocabs, load(v))
        config = self.string(CONFIG)
        model = self.call(
            "TranslationModel", config, load("model", 256), load("lexicalShortlist"), vocabs, 0
        )
        self.exports["free"](self.store, config)
        self.models[key] = model
        return model

    def translate(self, texts, route):
        models = [self.models[key] for key in route]
        msgs = self.call("VectorString")
        opts = self.call("VectorResponseOptions")
        for text in texts:
            value = self.string(text)
            self.call("VectorString.push_back", msgs, value)
            self.exports["free"](self.store, value)
            option = self.call("ResponseOptions")
            for field in ("qualityScores", "alignment", "html"):
                self.call("ResponseOptions." + field, option, 0)
            self.call("VectorResponseOptions.push_back", opts, option)
            self.call("ResponseOptions.delete", option)
        method = "translate" if len(route) == 1 else "translateViaPivoting"
        res = self.call("BlockingService." + method, self.service_ptr, *models, msgs, opts)
        out = []
        for i in range(len(texts)):
            obj = self.call("VectorResponse.get", res, i)
            p = self.call("Response.getTranslatedText", obj)
            self.call("Response.delete", obj)
            (n,) = self.read(p)
            out.append(bytes(self.memory.read(self.store, p + 4, p + 4 + n)).decode())
            self.exports["free"](self.store, p)
        self.call("VectorResponse.delete", res)
        self.call("VectorString.delete", msgs)
        self.call("VectorResponseOptions.delete", opts)
        return out


class Translator:
    """Serialize use of the store. Discard it after a trap or model removal."""

    def __init__(self):
        self.lock = threading.Lock()
        self.runtime = None

    def remove(self, key):
        # Serialize deletion with model lookup and translation in the same store.
        with self.lock:
            self.reset()
            catalog.remove(key)

    def close(self):
        with self.lock:
            self.reset()

    def reset(self):
        if self.runtime:
            self.runtime.store.close()
            self.runtime = None

    def translate(self, texts, source, target):
        if not isinstance(texts, list) or not all(isinstance(t, str) for t in texts):
            raise ValueError("Expected a list of strings")
        if not isinstance(source, str) or not isinstance(target, str):
            raise TypeError("Expected source and target language codes")
        if source == target:
            return {"texts": texts, "ms": 0}
        route = [f"{source}-{target}"] if "en" in (source, target) else [f"{source}-en", f"en-{target}"]
        keep = [i for i, t in enumerate(texts) if t.strip()]
        out = [""] * len(texts)
        if not keep:
            return {"texts": out, "ms": 0}
        with self.lock:
            for key in ["rt", *route]:
                if key not in catalog.FILES or (key != "rt" and key not in catalog.TRANSLATIONS):
                    raise ValueError(f"Unsupported translation direction {key}")
                for path, info in catalog.FILES[key].items():
                    if not catalog.valid(catalog.MODELS / key / path, info["size"]):
                        raise ValueError(f"Install translation package {key}")
            try:
                if self.runtime is None:
                    self.runtime = Runtime()
                for key in route:
                    self.runtime.model(key)
                start = time.perf_counter()
                translated = self.runtime.translate([texts[i] for i in keep], route)
                for i, value in zip(keep, translated, strict=True):
                    out[i] = value
                return {"texts": out, "ms": (time.perf_counter() - start) * 1000}
            except Exception:
                self.reset()
                raise
