let audioCtx = null

export function unlockAlertAudio() {
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!Ctx) return null
  if (!audioCtx) {
    audioCtx = new Ctx()
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {})
  }
  return audioCtx
}

export function playAlertBeep() {
  const ctx = unlockAlertAudio()
  if (!ctx || ctx.state !== 'running') return

  const playTone = (freq, startOffsetS, durationS) => {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffsetS)
    gain.gain.setValueAtTime(0.001, ctx.currentTime + startOffsetS)
    gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + startOffsetS + 0.03)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startOffsetS + durationS)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(ctx.currentTime + startOffsetS)
    osc.stop(ctx.currentTime + startOffsetS + durationS)
  }

  // Distinct two-tone emergency alert chime (880 Hz -> 1175 Hz)
  playTone(880, 0, 0.22)
  playTone(1175, 0.24, 0.28)
}
