# Earforge

Earforge es una herramienta de escritorio en desarrollo para transcripción y subtitulado de video. El proyecto prevé admitir múltiples backends, incluidas APIs compatibles con Whisper, y procesar archivos en lote para transcripciones masivas.

## Estado actual

La primera versión usa una interfaz web derivada de Earshot y un servidor que escucha en la interfaz local. Permite transcribir archivos, micrófono y audio de pestañas, reproducir audio con palabras sincronizadas, identificar hablantes, traducir y exportar transcripciones y subtítulos. Esta versión aporta la base para la aplicación de escritorio, la integración de otros backends y el procesamiento en lote.

## Usar en Windows

La instalación probada utiliza uv, Python 3.12, Node.js 26 y Chrome. Para GPU se necesita un controlador NVIDIA compatible con CUDA 12. Las bibliotecas CUDA y cuDNN del entorno están fijadas en uv.lock. Node ejecuta las rutinas de alineación y Bergamot sin instalar paquetes npm.

```powershell
.\serve.ps1
```

El lanzador abre el navegador y muestra la URL. Elige el primer puerto libre entre 8000 y 8009. Para volver siempre al mismo origen usá un puerto fijo. Las transcripciones, nombres de voces y preferencias son propios de cada perfil de navegador y origen, incluido el puerto. Los modelos se comparten en disco entre todos los puertos.

```powershell
.\serve.ps1 --port 8001 --no-open
```

En **Change** elegí Nano o Transcribe 2.0 (2B), CPU o GPU y pulsá **Load**. Con CUDA se puede elegir el decoder CPU o GPU y el encoder FP16 o FP32. Cambiar de motor recarga la página. **Measurements** muestra tiempos, actividad del motor, memoria de Python y VRAM ocupada en toda la GPU. **On this device** administra los modelos instalados y datos del navegador.

## Preparar otra instalación

Después de obtener este repositorio y disponer de uv y Node en PATH, ejecutá desde la raíz:

```powershell
uv sync --locked
uv run earforge models list
uv run earforge models install q4 large-q4 voice rt en-es es-en
uv run --locked --offline earforge
```

La instalación completa de estos modelos ocupa aproximadamente 3,2 GB, aparte del entorno Python. Se pueden instalar por separado. Cada paquete de voz de Cohere incluye ambos encoders, el decoder y el alineador. El instalador intenta reutilizar las revisiones correspondientes en la caché de Hugging Face. Los archivos faltantes se descargan a un temporal y se verifican por tamaño y hash cuando el catálogo lo proporciona.

Una vez instalados, los modelos se cargan desde `models/` sin buscar manifiestos remotos. La opción `--offline` de uv afecta al gestor de paquetes. La búsqueda de podcasts, la carga de medios externos y la instalación de idiomas nuevos requieren conexión. La traducción entre dos idiomas distintos del inglés usa inglés como puente y requiere ambas direcciones correspondientes.

## Arquitectura

- `serve.py` inicia FastAPI y ofrece la CLI. `earforge/app.py` sirve únicamente la WebUI, los recursos públicos y la API. No publica modelos, código Python ni el repositorio.
- `js/engine.js` mantiene los contratos Speech y Voice. El navegador captura y decodifica medios, programa bloques según la reproducción, gestiona pausas y reintentos y presenta actualizaciones parciales. Cada bloque se envía como PCM mono de 16 kHz en float32 por WebSocket a `/api/speech`. No se escribe el audio recibido en disco.
- `earforge/engine.py` realiza log-Mel, inferencia ONNX, decodificación con caché KV, control de repeticiones, detección de idioma, alineación ONNX y embeddings WeSpeaker. El servidor mantiene una configuración de reconocimiento activa y serializa la inferencia para limitar el uso de memoria. El alineador y WeSpeaker usan CPU. El navegador agrupa y nombra las voces.
- Python administra procesos auxiliares Node por entrada y salida estándar para preservar el algoritmo original de tiempos por palabra y los modelos de Mozilla. Bergamot sigue usando WASM en el servidor. La interfaz pide las traducciones por HTTP y conserva el orden de las frases.
- `earforge/catalog.py` contiene el instalador y el inventario local. Los catálogos de Cohere fijan las revisiones disponibles. El registro de traducción, la fuente Recursive y los ejemplos se distribuyen localmente.

## Validación

```powershell
uv run --offline --locked python -m pytest -q tests/test_api.py
uv run --offline --locked ruff check earforge tests serve.py
```

Para probar la interfaz usá un servidor local con los paquetes indicados, Google Chrome y un perfil temporal creado por Playwright. Ajustá la URL al puerto elegido.

```powershell
$env:EARFORGE_TEST_URL = "http://localhost:8001"
uv run --offline --locked python -X utf8 tests/browser.py
```

El ensayo bloquea solicitudes externas de la página, prueba el benchmark, el inventario y el modal, transcribe el ejemplo, comprueba SRT, JSON, Timeline, traducción y dictado con audio simulado, y cambia al modelo 2B en CPU. La captura física y la selección de pantalla requieren pruebas interactivas.

## Procedencia

Earforge toma como punto de partida la interfaz y los módulos JavaScript del Space de [Earshot](https://github.com/rjwittams/earshot), con licencia [Apache 2.0](LICENSE). Los ejemplos de audio provienen del repositorio original y se cotejaron con los hashes de Git LFS. Los modelos mantienen sus licencias originales, entre ellos Cohere Transcribe 2 y WeSpeaker ResNet34 (CC BY 4.0). Ver también [Bergamot](vendor/bergamot/LICENSE) y [Recursive](assets/recursive-OFL.txt).
