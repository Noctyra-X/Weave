import { Vec2 } from './math';

interface PositionSample {
  position: Vec2;
  timestamp: number;
}

/**
 * 拖拽快速抖动检测器（移植自 Project-Graph 的 ShakeDetector）。
 * 拖拽节点时左右/上下快速来回抖动即可触发「甩断父级连线」，让节点原地独立成自由分支。
 */
export class ShakeDetector {
  private samples: PositionSample[] = [];
  private lastSampleTime = 0;
  private triggered = false;

  private readonly sampleIntervalMs = 45;
  private readonly timeWindowMs = 520;
  private readonly minShakeDistance = 85;
  private readonly directionChangeThreshold = 3;
  private readonly minAspectRatio = 1.9;
  private readonly minFastMoves = 3;
  private readonly fastMoveStepPx = 22;

  recordPosition(screenPos: Vec2, now = Date.now()): boolean {
    if (this.triggered) return false;
    if (now - this.lastSampleTime < this.sampleIntervalMs) return false;

    this.lastSampleTime = now;
    this.samples.push({ position: screenPos.clone(), timestamp: now });

    const cutoff = now - this.timeWindowMs;
    while (this.samples.length > 0 && this.samples[0].timestamp < cutoff) {
      this.samples.shift();
    }

    if (this.detectShake()) {
      this.triggered = true;
      return true;
    }
    return false;
  }

  private detectShake(): boolean {
    if (this.samples.length < 5) return false;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const s of this.samples) {
      if (s.position.x < minX) minX = s.position.x;
      if (s.position.x > maxX) maxX = s.position.x;
      if (s.position.y < minY) minY = s.position.y;
      if (s.position.y > maxY) maxY = s.position.y;
    }

    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const maxSpan = Math.max(spanX, spanY);
    const minSpan = Math.min(spanX, spanY);

    if (maxSpan < this.minShakeDistance) return false;

    // 要求轨迹扁平（明确往复抖动而非画圆）
    const aspectRatio = minSpan > 4 ? maxSpan / minSpan : 99;
    if (aspectRatio < this.minAspectRatio) return false;

    const isHorizontal = spanX >= spanY;
    let directionChanges = 0;
    let lastDir = 0;
    let fastMoves = 0;

    for (let i = 1; i < this.samples.length; i++) {
      const prev = this.samples[i - 1].position;
      const curr = this.samples[i].position;
      const delta = isHorizontal ? curr.x - prev.x : curr.y - prev.y;

      if (Math.abs(delta) >= this.fastMoveStepPx) {
        fastMoves += 1;
      }
      if (Math.abs(delta) > 8) {
        const dir = delta > 0 ? 1 : -1;
        if (lastDir !== 0 && dir !== lastDir) {
          directionChanges += 1;
        }
        lastDir = dir;
      }
    }

    return directionChanges >= this.directionChangeThreshold && fastMoves >= this.minFastMoves;
  }

  reset(): void {
    this.samples = [];
    this.lastSampleTime = 0;
    this.triggered = false;
  }
}
