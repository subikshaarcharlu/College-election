$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$root=Split-Path -Parent $MyInvocation.MyCommand.Path
$audio=Join-Path $root 'public\assets\audio'
New-Item -ItemType Directory -Force -Path $audio | Out-Null
$synth=New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices=$synth.GetInstalledVoices() | Where-Object {$_.Enabled}
$preferred=$voices | Where-Object {$_.VoiceInfo.Culture.Name -eq 'en-IN'} | Select-Object -First 1
if(-not $preferred){$preferred=$voices | Where-Object {$_.VoiceInfo.Name -match 'Ravi|Heera|India'} | Select-Object -First 1}
if(-not $preferred){
  Write-Host 'No Indian-English Windows voice was found.' -ForegroundColor Yellow
  Write-Host 'The included clear offline audio files were kept unchanged.'
  Write-Host 'Install an English (India) speech voice in Windows Language settings, then run this file again.'
  exit 0
}
$synth.SelectVoice($preferred.VoiceInfo.Name)
$synth.Rate=-1
$synth.Volume=88
$started=Join-Path $audio 'voting-started.wav'
$completed=Join-Path $audio 'voting-completed.wav'
$synth.SetOutputToWaveFile($started)
$synth.Speak('Voting started.')
$synth.SetOutputToNull()
$synth.SetOutputToWaveFile($completed)
$synth.Speak('Voting completed.')
$synth.SetOutputToNull()
$synth.Dispose()
Write-Host "Local election voice prepared using: $($preferred.VoiceInfo.Name) [$($preferred.VoiceInfo.Culture.Name)]" -ForegroundColor Green
Write-Host 'Run the sound test on every booth and adjust Windows volume before election day.'
