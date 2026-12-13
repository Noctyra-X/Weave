export type MindMapSoundType =
  | 'slashAir'
  | 'sweepEdge'
  | 'sweepNode'
  | 'cutEdge'
  | 'cutNode'
  | 'cutImage'
  | 'edgeHit'
  | 'connect'
  | 'create'
  | 'delete'
  | 'detach'
  | 'fold'
  | 'unfold'
  | 'undo'
  | 'redo';

/**
 * 零外部依赖 Web Audio 拟真交互合成音效引擎。
 * 区分空挥刀光、扫过连线、扫过节点、斩断连线、斩碎节点、斩碎图片、撞击画布边缘、
 * 抖动甩断、磁吸挂载、折叠展开与撤销重做，并内置防爆音限流与连击微升调。
 */
export class SoundService {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private lastPlayedAt = new Map<string, number>();
  public enabled = true;

  private ensureContext(): AudioContext | null {
    if (!this.enabled) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const len = Math.floor(ctx.sampleRate * 0.28);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
    return buf;
  }

  /**
   * 播放交互音效；comboStep（0,1,2...）用于连扫/连斩时按五声音阶微抬音高，增强爽感。
   */
  play(type: MindMapSoundType, comboStep = 0): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    // 32ms 同类节流，防止一刀同时命中 8 个节点时瞬间叠加破音
    const nowMs = performance.now();
    const prev = this.lastPlayedAt.get(type) ?? 0;
    if (nowMs - prev < 32) return;
    this.lastPlayedAt.set(type, nowMs);

    const now = ctx.currentTime;
    const pentatonicMult = Math.pow(2, Math.min(8, Math.max(0, comboStep)) / 12);

    try {
      switch (type) {
        case 'slashAir':
          // 空挥破空「嗖—」：清脆气流过滤白噪
          this.noiseSweep(ctx, 2100, 480, 0.11, 0.065, 2.2, now);
          break;

        case 'sweepEdge':
          // 划刀扫过连线（预触感）：拨弦轻「叮」
          this.tone(ctx, 820 * pentatonicMult, 1080 * pentatonicMult, 0.07, 0.048, 'triangle', now);
          break;

        case 'sweepNode':
          // 划刀扫过节点（预触感）：金属轻擦「嚓」
          this.noiseSweep(ctx, 3400, 1800, 0.045, 0.042, 4.0, now);
          this.tone(ctx, 1180 * pentatonicMult, 1420 * pentatonicMult, 0.045, 0.032, 'sine', now);
          break;

        case 'cutEdge':
          // 斩断连线：崩断琴弦弹性回弹「嘣叮」
          this.tone(ctx, 740, 210, 0.11, 0.075, 'sawtooth', now);
          this.tone(ctx, 1120, 1560, 0.08, 0.04, 'triangle', now + 0.015);
          break;

        case 'cutNode': {
          // 斩碎文字节点：晶体「咔嚓」碎裂（脆噪 + 错落高频晶音）
          const boost = Math.min(1.35, 1 + comboStep * 0.08);
          this.noiseSweep(ctx, 4200, 1100, 0.09, 0.065 * boost, 1.8, now);
          this.tone(ctx, 1280 * pentatonicMult, 820, 0.07, 0.052, 'triangle', now);
          this.tone(ctx, 1680 * pentatonicMult, 1120, 0.08, 0.042, 'sine', now + 0.022);
          this.tone(ctx, 940, 420, 0.09, 0.045, 'triangle', now + 0.038);
          break;
        }

        case 'cutImage':
          // 斩碎图片卡片：相纸脆裂「嘶咔」+ 柔和低闷底音
          this.noiseSweep(ctx, 1900, 620, 0.13, 0.078, 1.4, now);
          this.tone(ctx, 260, 110, 0.11, 0.06, 'sine', now + 0.01);
          break;

        case 'edgeHit':
          // 刀光/拖拽撞到画布边缘（配合红色 SDF 闪光）：弹性低沉「咚」
          this.tone(ctx, 165, 62, 0.12, 0.09, 'sine', now);
          this.tone(ctx, 320, 140, 0.06, 0.04, 'triangle', now);
          break;

        case 'detach':
          // 拖拽抖动甩断：利落脱扣「啪咻」
          this.tone(ctx, 420, 690, 0.055, 0.065, 'triangle', now);
          this.tone(ctx, 640, 230, 0.12, 0.07, 'sine', now + 0.035);
          break;

        case 'connect':
          // 磁吸挂载 / 拉线成功：悦耳五度上行「叮咚」
          this.tone(ctx, 523.25, 587.33, 0.085, 0.062, 'sine', now);
          this.tone(ctx, 783.99, 880, 0.13, 0.068, 'triangle', now + 0.055);
          break;

        case 'create':
          // 新建节点：轻盈气泡「啵」
          this.tone(ctx, 460, 780, 0.085, 0.055, 'sine', now);
          break;

        case 'fold':
          // 折叠子节点：轻巧下行「咔」
          this.tone(ctx, 540, 350, 0.065, 0.045, 'triangle', now);
          break;

        case 'unfold':
          // 展开子节点：轻巧上行「哒」
          this.tone(ctx, 360, 560, 0.065, 0.045, 'triangle', now);
          break;

        case 'delete':
          // 键盘删除：粉尘消散轻噗声
          this.noiseSweep(ctx, 1200, 360, 0.11, 0.05, 1.5, now);
          this.tone(ctx, 290, 105, 0.13, 0.065, 'triangle', now);
          break;

        case 'undo':
          // 撤销：柔和下行双音
          this.tone(ctx, 520, 410, 0.065, 0.045, 'sine', now);
          this.tone(ctx, 390, 310, 0.075, 0.04, 'sine', now + 0.04);
          break;

        case 'redo':
          // 重做：柔和上行双音
          this.tone(ctx, 340, 440, 0.065, 0.045, 'sine', now);
          this.tone(ctx, 460, 580, 0.075, 0.04, 'sine', now + 0.04);
          break;
      }
    } catch {
      // 忽略自动播放策略异常
    }
  }

  private tone(
    ctx: AudioContext,
    startFreq: number,
    endFreq: number,
    duration: number,
    gainPeak: number,
    wave: OscillatorType,
    startTime: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(Math.max(25, startFreq), startTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(25, endFreq), startTime + duration);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + Math.min(0.012, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.015);
  }

  private noiseSweep(
    ctx: AudioContext,
    startFreq: number,
    endFreq: number,
    duration: number,
    gainPeak: number,
    q: number,
    startTime: number,
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(q, startTime);
    filter.frequency.setValueAtTime(Math.max(80, startFreq), startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, endFreq), startTime + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + Math.min(0.014, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(startTime);
    src.stop(startTime + duration + 0.02);
  }

  dispose(): void {
    this.noiseBuffer = null;
    this.lastPlayedAt.clear();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
