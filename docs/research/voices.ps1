$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$lines = @(
    @("Microsoft Helena Desktop","Bueno, eh, yo, yo pensaba que la factura se genera al confirmar la reserva."),
    @("Microsoft Sabina Desktop","La factura se genera cuando recibimos el pago del cliente."),
    @("Microsoft Pablo","Entonces hay que registrar los dos eventos por separado."),
    @("Microsoft Helena Desktop","Podemos guardar la fecha de cada operación en el sistema."),
    @("Microsoft Sabina Desktop","No."),
    @("Microsoft Sabina Desktop","Hay que conservar además el importe y la moneda.")
)
try {
    for ($i=0; $i -lt $lines.Count; $i++) {
        $voice.SelectVoice($lines[$i][0])
        $voice.SetOutputToWaveFile((Join-Path $PSScriptRoot "$i.wav"))
        $voice.Speak($lines[$i][1])
        $voice.SetOutputToNull()
    }
} finally { $voice.Dispose() }
