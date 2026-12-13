import { Camera } from './camera';
import {
  easeOutCubic,
  easeOutQuint,
  Rect,
  RgbaColor,
  Vec2,
} from './math';
import { EdgeGlowSize, ShatterBurstStyle, ThemePalette } from './types';

export interface Effect {
  tick(step60: number): void;
  isDone(): boolean;
  render(ctx: CanvasRenderingContext2D, camera: Camera, theme: ThemePalette): void;
}

abstract class TimedEffect implements Effect {
  protected time = 0;
  constructor(protected readonly maxTime: number) {}

  tick(step60: number): void {
    this.time += step60;
    this.onTick(step60);
  }

  protected onTick(_step60: number): void {
    // 子类按需覆写
  }

  get progress(): number {
    return Math.max(0, Math.min(1, this.time / this.maxTime));
  }

  isDone(): boolean {
    return this.time >= this.maxTime;
  }

  abstract render(ctx: CanvasRenderingContext2D, camera: Camera, theme: ThemePalette): void;
}

/**
 * 统一绘制直边菱形四边形光刃（拖拽预览与释放斩痕共用）：
 * 刀身保持利落的直边四边形，外层柔光晕仅按尾→头透明渐变衰减并轻度柔焦，
 * 保证头部粗处光晕柔和饱满、尾部细处自然消隐不发胖。
 */
export function drawTaperedEnergyBlade(
  ctx: CanvasRenderingContext2D,
  tail: Vec2,
  head: Vec2,
  color: RgbaColor,
  halfWidth: number,
  opacity = 1,
  glowSize = 8,
  coreColorHex = '#ffffff',
): void {
  const dir = head.sub(tail);
  const len = dir.len;
  if (len < 2 || halfWidth <= 0.1 || opacity <= 0.01) return;

  const unit = dir.norm();
  const normal = new Vec2(-unit.y, unit.x);
  const shoulderBack = Math.min(len * 0.25, Math.max(halfWidth * 2.4, 11));
  const shoulder = head.sub(unit.mul(shoulderBack));
  const tip = head.add(unit.mul(Math.max(4, halfWidth * 1.2)));

  const traceQuad = (w: number, tipExtend: number): Vec2 => {
    const tPt = tip.add(unit.mul(tipExtend));
    const left = shoulder.add(normal.mul(w));
    const right = shoulder.sub(normal.mul(w));
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y);
    ctx.lineTo(left.x, left.y);
    ctx.lineTo(tPt.x, tPt.y);
    ctx.lineTo(right.x, right.y);
    ctx.closePath();
    return tPt;
  };

  ctx.save();

  // 1. 外层柔光晕（由 bladeGlowSize 控制扩散范围，0 = 完全关闭光晕）
  const glow = Math.max(0, Math.min(20, glowSize));
  if (glow > 0.1) {
    const spreadMult = 1 + (glow / 20) * 1.1;
    ctx.save();
    const glowTip = traceQuad(halfWidth * spreadMult, halfWidth * (glow / 28));
    const glowGrad = ctx.createLinearGradient(tail.x, tail.y, glowTip.x, glowTip.y);
    glowGrad.addColorStop(0, color.withAlpha(0).toCss());
    glowGrad.addColorStop(0.5, color.withAlpha(0.12 * opacity).toCss());
    glowGrad.addColorStop(0.84, color.withAlpha(0.32 * opacity).toCss());
    glowGrad.addColorStop(1, color.withAlpha(0.18 * opacity).toCss());
    ctx.shadowColor = color.withAlpha(0.62 * opacity).toCss();
    ctx.shadowBlur = glow;
    ctx.fillStyle = glowGrad;
    ctx.fill();
    ctx.restore();
  }

  // 2. 利落直边四边形刀身主体
  const bodyTip = traceQuad(halfWidth, 0);
  const bodyGrad = ctx.createLinearGradient(tail.x, tail.y, bodyTip.x, bodyTip.y);
  bodyGrad.addColorStop(0, color.withAlpha(0.32 * opacity).toCss());
  bodyGrad.addColorStop(0.45, color.withAlpha(0.85 * opacity).toCss());
  bodyGrad.addColorStop(0.85, color.withAlpha(0.96 * opacity).toCss());
  bodyGrad.addColorStop(1, color.withAlpha(0.98 * opacity).toCss());
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // 3. 可自定义颜色（或关闭）的渐缩直边刀芯
  if (coreColorHex && coreColorHex.trim()) {
    const coreTip = traceQuad(Math.max(0.55, halfWidth * 0.36), -halfWidth * 0.15);
    const core = RgbaColor.parse(coreColorHex, new RgbaColor(255, 255, 255, 1));
    const coreGrad = ctx.createLinearGradient(tail.x, tail.y, coreTip.x, coreTip.y);
    coreGrad.addColorStop(0, core.withAlpha(0).toCss());
    coreGrad.addColorStop(0.4, core.withAlpha(0.55 * opacity).toCss());
    coreGrad.addColorStop(0.85, core.withAlpha(0.9 * opacity).toCss());
    coreGrad.addColorStop(1, core.withAlpha(0.82 * opacity).toCss());
    ctx.fillStyle = coreGrad;
    ctx.fill();
  }

  ctx.restore();
}

/** 1. 激光刀光斩痕（移植自 LineCuttingEffect，升级为等比多层能量光刃） */
export class LineCuttingEffect extends TimedEffect {
  constructor(
    private readonly from: Vec2,
    private readonly to: Vec2,
    private readonly fromColor: RgbaColor,
    private readonly toColor: RgbaColor,
    private readonly width = 12,
    maxTime = 16,
    private readonly glowSize = 8,
    private readonly coreColorHex = '#ffffff',
  ) {
    super(maxTime);
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const p = this.progress;
    const fromS = camera.worldToScreen(this.from);
    const toS = camera.worldToScreen(this.to);
    const tail = new Vec2(
      fromS.x + (toS.x - fromS.x) * easeOutCubic(p),
      fromS.y + (toS.y - fromS.y) * easeOutCubic(p),
    );

    const scale = Math.max(0.65, camera.currentScale);
    const halfW = ((1 - p) * this.width * scale) / 2;
    const color = this.fromColor.mix(this.toColor, p * 0.35);
    drawTaperedEnergyBlade(
      ctx,
      tail,
      toS,
      color,
      halfW,
      1 - p * 0.88,
      this.glowSize,
      this.coreColorHex,
    );
  }
}

/** 2. 连线切断回弹消散（移植并升级自 EdgeCutEffect，支持曲线折线回弹） */
export class EdgeCutEffect extends TimedEffect {
  private readonly headPoly: Vec2[];
  private readonly tailPoly: Vec2[];

  constructor(
    polyline: Vec2[],
    cutPoint: Vec2,
    private readonly color: RgbaColor,
    maxTime = 42,
  ) {
    super(maxTime);
    // 在离 cutPoint 最近的段处一分为二
    if (polyline.length < 2) {
      this.headPoly = [cutPoint, cutPoint];
      this.tailPoly = [cutPoint, cutPoint];
      return;
    }
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < polyline.length - 1; i++) {
      const mid = polyline[i].add(polyline[i + 1]).mul(0.5);
      const d = mid.dist(cutPoint);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    this.headPoly = [...polyline.slice(0, bestIdx + 1), cutPoint];
    this.tailPoly = [cutPoint, ...polyline.slice(bestIdx + 1)];
  }

  private sampleTrimmed(poly: Vec2[], keepRatio: number, fromStart: boolean): Vec2[] {
    if (poly.length < 2 || keepRatio <= 0.01) return [];
    const ordered = fromStart ? poly : [...poly].reverse();
    let total = 0;
    const segLens: number[] = [];
    for (let i = 0; i < ordered.length - 1; i++) {
      const l = ordered[i].dist(ordered[i + 1]);
      segLens.push(l);
      total += l;
    }
    const targetLen = total * Math.max(0, Math.min(1, keepRatio));
    const out: Vec2[] = [ordered[0]];
    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
      if (acc + segLens[i] >= targetLen) {
        const remain = targetLen - acc;
        const frac = segLens[i] > 1e-4 ? remain / segLens[i] : 0;
        const p = ordered[i].add(ordered[i + 1].sub(ordered[i]).mul(frac));
        out.push(p);
        break;
      }
      acc += segLens[i];
      out.push(ordered[i + 1]);
    }
    return out;
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const p = this.progress;
    const keep = 1 - easeOutQuint(p);
    const alpha = Math.max(0, 1 - p * 1.05);
    if (keep <= 0.01 || alpha <= 0.01) return;

    const head = this.sampleTrimmed(this.headPoly, keep, true);
    const tail = this.sampleTrimmed(this.tailPoly, keep, false);

    ctx.save();
    ctx.strokeStyle = this.color.withAlpha(alpha).toCss();
    ctx.lineWidth = Math.max(1.5, 2.6 * camera.currentScale * (1 - p * 0.4));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const seg of [head, tail]) {
      if (seg.length < 2) continue;
      ctx.beginPath();
      const first = camera.worldToScreen(seg[0]);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < seg.length; i++) {
        const pt = camera.worldToScreen(seg[i]);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

interface PolygonShard {
  points: Vec2[];
  vel: Vec2;
  center: Vec2;
  angle: number;
  angVel: number;
}

/** 3. 节点劈裂碎片特效（移植自 EntitySplitEffect：刀光斩断节点飞散） */
export class EntitySplitEffect extends TimedEffect {
  private readonly shards: PolygonShard[] = [];
  private readonly gravity = 0.48;

  constructor(
    rect: Rect,
    cutPoints: Vec2[],
    private readonly fillColor: RgbaColor,
    private readonly strokeColor: RgbaColor,
    maxTime = 46,
  ) {
    super(maxTime);
    const corners = [rect.leftTop, rect.rightTop, rect.rightBottom, rect.leftBottom];

    if (cutPoints.length === 2 && !rect.contains(cutPoints[1], -1)) {
      // 穿过整个矩形：沿切割线分为左右两半
      const [p1, p2] = cutPoints;
      const lineVec = p2.sub(p1);
      const polyA: Vec2[] = [p1, p2];
      const polyB: Vec2[] = [p1, p2];

      for (const c of corners) {
        const cross = lineVec.x * (c.y - p1.y) - lineVec.y * (c.x - p1.x);
        if (cross >= 0) polyA.push(c);
        else polyB.push(c);
      }

      const sortClockwise = (pts: Vec2[]): Vec2[] => {
        const cx = pts.reduce((s, v) => s + v.x, 0) / pts.length;
        const cy = pts.reduce((s, v) => s + v.y, 0) / pts.length;
        return [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
      };

      const perp = new Vec2(-lineVec.y, lineVec.x).norm();
      const buildShard = (raw: Vec2[], sign: 1 | -1): PolygonShard => {
        const sorted = sortClockwise(raw);
        const cx = sorted.reduce((s, v) => s + v.x, 0) / sorted.length;
        const cy = sorted.reduce((s, v) => s + v.y, 0) / sorted.length;
        return {
          points: sorted,
          center: new Vec2(cx, cy),
          vel: perp.mul(sign * (2.6 + Math.random() * 1.4)).add(new Vec2(0, -2.8)),
          angle: 0,
          angVel: sign * (0.03 + Math.random() * 0.03),
        };
      };

      if (polyA.length >= 3) this.shards.push(buildShard(polyA, 1));
      if (polyB.length >= 3) this.shards.push(buildShard(polyB, -1));
    } else {
      // 刀尖停在节点内或无明确穿出点：裂为 4 块三角碎片四散飞出
      const hub = cutPoints[cutPoints.length - 1] ?? rect.center;
      for (let i = 0; i < 4; i++) {
        const c1 = corners[i];
        const c2 = corners[(i + 1) % 4];
        const pts = [hub, c1, c2];
        const cx = (hub.x + c1.x + c2.x) / 3;
        const cy = (hub.y + c1.y + c2.y) / 3;
        const center = new Vec2(cx, cy);
        const outDir = center.sub(rect.center).norm();
        this.shards.push({
          points: pts,
          center,
          vel: outDir.mul(3.2 + Math.random() * 1.8).add(new Vec2(0, -3.2)),
          angle: 0,
          angVel: (Math.random() - 0.5) * 0.1,
        });
      }
    }
  }

  protected onTick(step60: number): void {
    for (const s of this.shards) {
      s.vel = new Vec2(s.vel.x * Math.pow(0.985, step60), s.vel.y + this.gravity * step60);
      const delta = s.vel.mul(step60);
      s.center = s.center.add(delta);
      s.points = s.points.map((pt) => pt.add(delta));
      s.angle += s.angVel * step60;
    }
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const alpha = Math.max(0, 1 - easeOutCubic(this.progress));
    if (alpha <= 0.01) return;

    ctx.save();
    ctx.fillStyle = this.fillColor.withAlpha(alpha * 0.88).toCss();
    ctx.strokeStyle = this.strokeColor.withAlpha(alpha).toCss();
    ctx.lineWidth = Math.max(1, 1.5 * camera.currentScale);

    for (const s of this.shards) {
      const pivot = camera.worldToScreen(s.center);
      ctx.save();
      ctx.translate(pivot.x, pivot.y);
      ctx.rotate(s.angle);
      ctx.beginPath();
      s.points.forEach((pt, idx) => {
        const sp = camera.worldToScreen(pt).sub(pivot);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }
}

interface SparkParticle {
  pos: Vec2;
  vel: Vec2;
  angle: number;
  angVel: number;
  size: number;
  isTriangle: boolean;
}

/** 4. 火花迸射特效（移植自 SparkBurstEffect） */
export class SparkBurstEffect extends TimedEffect {
  private readonly particles: SparkParticle[] = [];
  private readonly gravity = 0.28;

  constructor(
    origin: Vec2,
    dirAngle: number,
    private readonly color: RgbaColor,
    count = 11,
    spreadRad = Math.PI / 2.6,
    maxTime = 36,
  ) {
    super(maxTime);
    for (let i = 0; i < count; i++) {
      const a = dirAngle + (Math.random() - 0.5) * spreadRad;
      const speed = 2.2 + Math.random() * 4.4;
      this.particles.push({
        pos: origin.clone(),
        vel: new Vec2(Math.cos(a) * speed, Math.sin(a) * speed),
        angle: Math.random() * Math.PI * 2,
        angVel: (Math.random() - 0.5) * 0.35,
        size: 3 + Math.random() * 3.2,
        isTriangle: Math.random() > 0.45,
      });
    }
  }

  protected onTick(step60: number): void {
    for (const p of this.particles) {
      p.vel = new Vec2(p.vel.x * Math.pow(0.96, step60), p.vel.y + this.gravity * step60);
      p.pos = p.pos.add(p.vel.mul(step60));
      p.angle += p.angVel * step60;
    }
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const alpha = Math.max(0, 1 - this.progress);
    if (alpha <= 0.01) return;

    ctx.save();
    ctx.fillStyle = this.color.withAlpha(alpha).toCss();
    for (const p of this.particles) {
      const sp = camera.worldToScreen(p.pos);
      const r = p.size * Math.max(0.65, camera.currentScale) * (1 - this.progress * 0.4);
      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate(p.angle);
      if (p.isTriangle) {
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r * 0.85, r * 0.8);
        ctx.lineTo(-r * 0.85, r * 0.8);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(-r / 2, -r / 2, r, r);
      }
      ctx.restore();
    }
    ctx.restore();
  }
}

/** 5. 环形能量波扩散（移植自 CircleFlameEffect） */
export class CircleFlameEffect extends TimedEffect {
  constructor(
    private readonly center: Vec2,
    private readonly maxRadius: number,
    private readonly color: RgbaColor,
    maxTime = 20,
  ) {
    super(maxTime);
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const p = this.progress;
    const radius = Math.max(1, easeOutCubic(p) * this.maxRadius * camera.currentScale);
    const alpha = Math.max(0, (1 - p) * 0.65);
    const sp = camera.worldToScreen(this.center);

    ctx.save();
    const grad = ctx.createRadialGradient(sp.x, sp.y, radius * 0.15, sp.x, sp.y, radius);
    grad.addColorStop(0, this.color.withAlpha(0).toCss());
    grad.addColorStop(0.7, this.color.withAlpha(alpha * 0.45).toCss());
    grad.addColorStop(1, this.color.withAlpha(alpha).toCss());

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

/** 5b. 节点切碎中心爆点特效（4 种预设：十字星芒 / 断裂波环 / 菱形脉冲 / 极简裂口） */
export class ShatterBurstEffect extends TimedEffect {
  constructor(
    private readonly center: Vec2,
    private readonly baseRadius: number,
    private readonly slashAngle: number,
    private readonly color: RgbaColor,
    private readonly style: ShatterBurstStyle = 'cross',
    maxTime = 26,
  ) {
    super(maxTime);
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera, theme: ThemePalette): void {
    const p = this.progress;
    const sp = camera.worldToScreen(this.center);
    const scale = Math.max(0.55, camera.currentScale);
    const rBase = Math.max(24, this.baseRadius) * scale;

    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate(this.slashAngle);

    if (this.style === 'cross') {
      // A: 十字斩击星芒（沿刀光主轴细长星芒 + 垂直短星芒 + 中心白热芯）
      const pop = easeOutQuint(Math.min(1, p * 2.2));
      const fade = Math.max(0, 1 - easeOutCubic(p));
      if (fade <= 0.01) {
        ctx.restore();
        return;
      }
      const mainLen = (rBase * 0.95 + pop * rBase * 1.1) * (1 - p * 0.12);
      const mainW = Math.max(0.8, (1 - p) * 6.5 * scale);
      const crossLen = (rBase * 0.34 + pop * rBase * 0.48) * (1 - p * 0.2);
      const crossW = Math.max(0.6, (1 - p) * 4.2 * scale);

      const drawStarBeam = (lx: number, wy: number, fill: string, blur: number): void => {
        ctx.save();
        if (blur > 0) {
          ctx.shadowColor = this.color.withAlpha(0.7 * fade).toCss();
          ctx.shadowBlur = blur;
        }
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.moveTo(-lx, 0);
        ctx.lineTo(0, -wy);
        ctx.lineTo(lx, 0);
        ctx.lineTo(0, wy);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };

      drawStarBeam(mainLen, mainW, this.color.withAlpha(0.9 * fade).toCss(), 10);
      drawStarBeam(crossW, crossLen, this.color.withAlpha(0.78 * fade).toCss(), 6);
      drawStarBeam(mainLen * 0.65, mainW * 0.42, `rgba(255,255,255,${(0.95 * fade).toFixed(3)})`, 0);
      drawStarBeam(crossW * 0.45, crossLen * 0.62, `rgba(255,255,255,${(0.9 * fade).toFixed(3)})`, 0);
    } else if (this.style === 'ring') {
      // B: 断裂冲击波环（空心细环扩散并裂成 4 段弧线飞散）
      const e = easeOutQuint(p);
      const fade = Math.max(0, 1 - p);
      if (fade <= 0.01) {
        ctx.restore();
        return;
      }
      const rOuter = rBase * 0.35 + e * rBase * 0.95;
      const rInner = rBase * 0.2 + e * rBase * 0.55;
      const gap = 0.14 + e * 0.42;

      ctx.rotate(p * 0.35);
      ctx.strokeStyle = this.color.withAlpha(0.92 * fade).toCss();
      ctx.lineWidth = Math.max(1, 2.8 * scale * (1 - p * 0.65));
      ctx.lineCap = 'round';
      for (let i = 0; i < 4; i++) {
        const a0 = i * (Math.PI / 2) + gap;
        const a1 = (i + 1) * (Math.PI / 2) - gap;
        if (a1 > a0) {
          ctx.beginPath();
          ctx.arc(0, 0, rOuter, a0, a1);
          ctx.stroke();
        }
      }
      ctx.strokeStyle = theme.isDark
        ? `rgba(255,255,255,${(0.55 * fade).toFixed(3)})`
        : this.color.withAlpha(0.45 * fade).toCss();
      ctx.lineWidth = Math.max(0.8, 1.2 * scale);
      ctx.beginPath();
      ctx.arc(0, 0, rInner, 0, Math.PI * 2);
      ctx.stroke();
    } else if (this.style === 'diamond') {
      // C: 菱形能量脉冲（双层空心锐角菱形扩散）
      const e = easeOutQuint(p);
      const fade = Math.max(0, 1 - p);
      if (fade <= 0.01) {
        ctx.restore();
        return;
      }
      const rx = rBase * 0.34 + e * rBase * 1.05;
      const ry = rBase * 0.22 + e * rBase * 0.68;

      const traceDiamond = (a: number, b: number): void => {
        ctx.beginPath();
        ctx.moveTo(0, -b);
        ctx.lineTo(a, 0);
        ctx.lineTo(0, b);
        ctx.lineTo(-a, 0);
        ctx.closePath();
      };

      ctx.shadowColor = this.color.withAlpha(0.55 * fade).toCss();
      ctx.shadowBlur = 8;
      ctx.strokeStyle = this.color.withAlpha(0.92 * fade).toCss();
      ctx.lineWidth = Math.max(1, 2.4 * scale * (1 - p * 0.6));
      traceDiamond(rx, ry);
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = theme.isDark
        ? `rgba(255,255,255,${(0.65 * fade).toFixed(3)})`
        : this.color.withAlpha(0.48 * fade).toCss();
      ctx.lineWidth = Math.max(0.8, 1.1 * scale);
      traceDiamond(rx * 0.62, ry * 0.62);
      ctx.stroke();
    } else if (this.style === 'circle') {
      // E: 经典圆环能量波扩散（保留为可选预设）
      const radius = Math.max(1, easeOutCubic(p) * rBase * 1.15);
      const alpha = Math.max(0, (1 - p) * 0.65);
      if (alpha > 0.01) {
        const grad = ctx.createRadialGradient(0, 0, radius * 0.15, 0, 0, radius);
        grad.addColorStop(0, this.color.withAlpha(0).toCss());
        grad.addColorStop(0.7, this.color.withAlpha(alpha * 0.45).toCss());
        grad.addColorStop(1, this.color.withAlpha(alpha).toCss());
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // D: 极简裂口闪光（仅在断口处闪一道炽亮裂纹线）
      const fade = Math.max(0, 1 - easeOutCubic(p));
      if (fade <= 0.01) {
        ctx.restore();
        return;
      }
      const halfLen = rBase * 0.62 + easeOutQuint(p) * rBase * 0.72;
      const halfW = Math.max(0.6, (1 - p) * 3.8 * scale);

      ctx.shadowColor = this.color.withAlpha(0.8 * fade).toCss();
      ctx.shadowBlur = 10;
      ctx.fillStyle = this.color.withAlpha(0.92 * fade).toCss();
      ctx.beginPath();
      ctx.moveTo(-halfLen, 0);
      ctx.lineTo(0, -halfW);
      ctx.lineTo(halfLen, 0);
      ctx.lineTo(0, halfW);
      ctx.closePath();
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.fillStyle = `rgba(255,255,255,${(0.95 * fade).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(-halfLen * 0.72, 0);
      ctx.lineTo(0, -halfW * 0.42);
      ctx.lineTo(halfLen * 0.72, 0);
      ctx.lineTo(0, halfW * 0.42);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }
}

/** 6. 新建节点三层光环脉冲（移植自 CreateFlashEffect） */
export class CreateFlashEffect extends TimedEffect {
  constructor(
    private readonly rect: Rect,
    private readonly color: RgbaColor,
    private readonly maxBlur: number,
    private readonly radius = 10,
    maxTime = 28,
  ) {
    super(maxTime);
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const p = this.progress;
    const alpha = Math.max(0, 1 - easeOutCubic(p));
    if (alpha <= 0.01) return;

    const expand = easeOutCubic(p) * 14;
    const sr = camera.worldRectToScreen(this.rect.expand(expand));
    const r = Math.min(sr.h / 2, (this.radius + expand * 0.35) * camera.currentScale);

    ctx.save();
    ctx.strokeStyle = this.color.withAlpha(alpha * 0.85).toCss();
    ctx.lineWidth = Math.max(1.2, 2.2 * camera.currentScale * (1 - p * 0.5));
    ctx.shadowColor = this.color.withAlpha(alpha * 0.9).toCss();
    ctx.shadowBlur = this.maxBlur * (1 - p);

    drawRoundedRectPath(ctx, sr.x, sr.y, sr.w, sr.h, r);
    ctx.stroke();
    ctx.restore();
  }
}

interface DustParticle {
  pos: Vec2;
  vel: Vec2;
  size: number;
}

/** 7. 节点删除爆裂粉尘（移植自 ExplodeDashEffect） */
export class ExplodeDashEffect extends TimedEffect {
  private readonly dots: DustParticle[] = [];

  constructor(
    rect: Rect,
    private readonly color: RgbaColor,
    count = 28,
    maxTime = 28,
  ) {
    super(maxTime);
    const center = rect.center;
    for (let i = 0; i < count; i++) {
      const px = rect.left + Math.random() * rect.w;
      const py = rect.top + Math.random() * rect.h;
      const pos = new Vec2(px, py);
      const dir = pos.sub(center).norm();
      const speed = 1.6 + Math.random() * 4.2;
      this.dots.push({
        pos,
        vel: dir.mul(speed),
        size: 2.2 + Math.random() * 2.5,
      });
    }
  }

  protected onTick(step60: number): void {
    for (const d of this.dots) {
      d.vel = d.vel.mul(Math.pow(0.91, step60));
      d.pos = d.pos.add(d.vel.mul(step60));
    }
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const alpha = Math.max(0, 1 - this.progress);
    if (alpha <= 0.01) return;

    ctx.save();
    ctx.fillStyle = this.color.withAlpha(alpha * 0.9).toCss();
    for (const d of this.dots) {
      const sp = camera.worldToScreen(d.pos);
      const s = d.size * Math.max(0.7, camera.currentScale) * (1 - this.progress * 0.45);
      ctx.fillRect(sp.x - s / 2, sp.y - s / 2, s, s);
    }
    ctx.restore();
  }
}

/** 8. 拖拽残影尾迹粒子（移植自 NodeMoveShadowEffect） */
export class NodeMoveShadowEffect extends TimedEffect {
  private readonly dots: DustParticle[] = [];

  constructor(
    rect: Rect,
    velocity: Vec2,
    private readonly color: RgbaColor,
    maxTime = 22,
  ) {
    super(maxTime);
    const dir = velocity.len > 0.1 ? velocity.norm() : new Vec2(1, 0);
    // 在节点拖曳方向的反侧生成 2 颗微光拖尾粒子
    for (let i = 0; i < 2; i++) {
      const px = rect.left + Math.random() * rect.w;
      const py = rect.top + Math.random() * rect.h;
      this.dots.push({
        pos: new Vec2(px, py),
        vel: dir.mul(-(0.8 + Math.random() * 1.4)),
        size: 2.4 + Math.random() * 2.2,
      });
    }
  }

  protected onTick(step60: number): void {
    for (const d of this.dots) {
      d.vel = d.vel.mul(Math.pow(0.92, step60));
      d.pos = d.pos.add(d.vel.mul(step60));
    }
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const alpha = Math.max(0, (1 - this.progress) * 0.6);
    if (alpha <= 0.01) return;

    ctx.save();
    ctx.fillStyle = this.color.withAlpha(alpha).toCss();
    for (const d of this.dots) {
      const sp = camera.worldToScreen(d.pos);
      const s = d.size * Math.max(0.6, camera.currentScale);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, s / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

/** 9. 视口四边 Rounded-Box SDF 柔和内发光闪烁（零接缝、零四角叠色、C1 平滑圆角衰减） */
export class ViewOutlineFlashEffect extends TimedEffect {
  private static cacheCanvas: HTMLCanvasElement | null = null;
  private static cacheKey = '';

  constructor(
    private readonly color: RgbaColor,
    maxTime = 20,
    private readonly intensity = 0.4,
    private readonly sizeMode: EdgeGlowSize = 'auto',
  ) {
    super(maxTime);
  }

  private computeThickness(w: number, h: number): number {
    const shortSide = Math.min(w, h);
    switch (this.sizeMode) {
      case 'thin':
        return Math.max(12, Math.min(22, shortSide * 0.024));
      case 'medium':
        return Math.max(24, Math.min(52, shortSide * 0.055));
      case 'wide':
        return Math.max(40, Math.min(84, shortSide * 0.095));
      case 'auto':
      default:
        // 默认按画布短边 4% 自适应，封顶 40px、保底 18px，克制细腻
        return Math.max(18, Math.min(40, shortSide * 0.04));
    }
  }

  /** 生成并缓存低分辨率 Rounded-Box SDF 辉光纹理，双线性放大后丝滑无任何对角线接缝或四角叠加 */
  private getOrBuildSdfTexture(
    ownerDoc: Document,
    w: number,
    h: number,
    t: number,
  ): HTMLCanvasElement | null {
    const aspect = w / Math.max(1, h);
    const texW = 240;
    const texH = Math.max(80, Math.min(240, Math.round(texW / Math.max(0.35, Math.min(3.2, aspect)))));
    const tNormX = (t / Math.max(1, w)) * texW;
    const tNormY = (t / Math.max(1, h)) * texH;
    const key = `${texW}x${texH}:${tNormX.toFixed(1)}:${tNormY.toFixed(1)}:${Math.round(this.color.r)},${Math.round(this.color.g)},${Math.round(this.color.b)}`;

    if (ViewOutlineFlashEffect.cacheCanvas && ViewOutlineFlashEffect.cacheKey === key) {
      return ViewOutlineFlashEffect.cacheCanvas;
    }

    const canvas = ViewOutlineFlashEffect.cacheCanvas ?? ownerDoc.createElement('canvas');
    canvas.width = texW;
    canvas.height = texH;
    const g = canvas.getContext('2d');
    if (!g) return null;

    const img = g.createImageData(texW, texH);
    const data = img.data;
    const halfW = texW / 2;
    const halfH = texH / 2;
    const tAvg = Math.max(1, (tNormX + tNormY) / 2);
    // 内安全区半尺寸（留出各向一致的屏幕像素厚度）与平滑圆角半径
    const innerHalfW = Math.max(1, halfW - tNormX);
    const innerHalfH = Math.max(1, halfH - tNormY);
    // 紧致超椭圆（L4 squircle）内安全区：收紧四角圆弧紧贴视口直角，同时保持 C1 平滑无接缝
    const bx = innerHalfW;
    const by = innerHalfH;

    const cr = Math.round(this.color.r);
    const cg = Math.round(this.color.g);
    const cb = Math.round(this.color.b);

    let idx = 0;
    for (let y = 0; y < texH; y++) {
      const py = Math.abs(y + 0.5 - halfH);
      const qy = py - by;
      const qyPos = qy > 0 ? qy : 0;
      const qy4 = qyPos * qyPos * qyPos * qyPos;
      for (let x = 0; x < texW; x++) {
        const px = Math.abs(x + 0.5 - halfW);
        const qx = px - bx;
        const qxPos = qx > 0 ? qx : 0;

        // L4 超椭圆盒有向距离场：直边精确线性衰减，四角平滑紧贴直角（不过度圆润、绝无斜缝与叠色）
        const outside = Math.pow(qxPos * qxPos * qxPos * qxPos + qy4, 0.25);
        const inside = Math.min(Math.max(qx, qy), 0);
        const sdf = outside + inside;

        if (sdf > 0) {
          const u = Math.min(1, sdf / tAvg);
          const falloff = Math.pow(u, 1.7);
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
          data[idx + 3] = Math.round(falloff * 255);
        }
        idx += 4;
      }
    }

    g.putImageData(img, 0, 0);
    ViewOutlineFlashEffect.cacheCanvas = canvas;
    ViewOutlineFlashEffect.cacheKey = key;
    return canvas;
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const p = this.progress;
    // sin 峰形脉冲：中间最亮、两头柔和淡出
    const pulse = Math.sin(Math.min(1, p) * Math.PI);
    const alpha = Math.max(0, this.intensity * pulse);
    if (alpha <= 0.005) return;

    const { width: w, height: h } = camera.getViewport();
    const t = Math.min(this.computeThickness(w, h), w * 0.45, h * 0.45);
    const tex = this.getOrBuildSdfTexture(ctx.canvas.ownerDocument, w, h, t);
    if (!tex) return;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tex, 0, 0, w, h);
    ctx.restore();
  }
}

export function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export class EffectEngine {
  private effects: Effect[] = [];
  public enabled = true;

  add(effect: Effect): void {
    if (!this.enabled) return;
    this.effects.push(effect);
  }

  /** 创建节点三层复合脉冲光环 */
  spawnCreateFlash(rect: Rect, color: RgbaColor, radius = 10): void {
    if (!this.enabled) return;
    this.effects.push(new CreateFlashEffect(rect, color, 28, radius, 16));
    this.effects.push(new CreateFlashEffect(rect, color, 16, radius, 26));
    this.effects.push(new CreateFlashEffect(rect, color, 8, radius, 36));
  }

  /** 连线连接成功组合特效（能量波 + 激光束 + 双向火花） */
  spawnConnectBurst(from: Vec2, to: Vec2, color: RgbaColor, flashColor: RgbaColor): void {
    if (!this.enabled) return;
    this.effects.push(new CircleFlameEffect(to, 56, color, 20));
    this.effects.push(new LineCuttingEffect(from, to, color, flashColor, 10, 18));
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    this.effects.push(new SparkBurstEffect(to, angle, color, 10, Math.PI / 2, 34));
    this.effects.push(new SparkBurstEffect(to, angle + Math.PI, flashColor, 8, Math.PI / 2.4, 30));
  }

  /** 切断/甩断连线组合特效 */
  spawnEdgeCut(
    polyline: Vec2[],
    cutPoint: Vec2,
    color: RgbaColor,
    slashFrom?: Vec2,
    slashTo?: Vec2,
    bladeGlowSize = 8,
    bladeCoreColor = '#ffffff',
    burstStyle: ShatterBurstStyle = 'cross',
  ): void {
    if (!this.enabled) return;
    this.effects.push(new EdgeCutEffect(polyline, cutPoint, color, 40));
    const angle = slashFrom && slashTo ? Math.atan2(slashTo.y - slashFrom.y, slashTo.x - slashFrom.x) : -Math.PI / 2;
    this.effects.push(new SparkBurstEffect(cutPoint, angle, color, 12, Math.PI * 0.75, 36));
    const maxTime = burstStyle === 'ring' || burstStyle === 'diamond' ? 24 : 18;
    this.effects.push(new ShatterBurstEffect(cutPoint, 30, angle, color, burstStyle, maxTime));
    if (slashFrom && slashTo) {
      this.effects.push(
        new LineCuttingEffect(
          slashFrom,
          slashTo,
          color,
          new RgbaColor(255, 255, 255, 1),
          11,
          15,
          bladeGlowSize,
          bladeCoreColor,
        ),
      );
    }
  }

  /** 斩裂节点特效 */
  spawnNodeSplit(
    rect: Rect,
    cutPoints: Vec2[],
    fillColor: RgbaColor,
    strokeColor: RgbaColor,
    slashDirAngle: number,
    burstStyle: ShatterBurstStyle = 'cross',
  ): void {
    if (!this.enabled) return;
    this.effects.push(new EntitySplitEffect(rect, cutPoints, fillColor, strokeColor, 46));
    const hub = cutPoints[0] ?? rect.center;
    this.effects.push(new SparkBurstEffect(hub, slashDirAngle, strokeColor, 14, Math.PI * 0.85, 38));
    const maxTime = burstStyle === 'ring' || burstStyle === 'diamond' ? 28 : 22;
    this.effects.push(
      new ShatterBurstEffect(
        rect.center,
        Math.max(rect.w, rect.h) * 0.55,
        slashDirAngle,
        strokeColor,
        burstStyle,
        maxTime,
      ),
    );
  }

  tick(dtSeconds: number): boolean {
    if (this.effects.length === 0) return false;
    const step60 = Math.min(2.5, Math.max(0.1, dtSeconds * 60));
    for (const e of this.effects) {
      e.tick(step60);
    }
    this.effects = this.effects.filter((e) => !e.isDone());
    // 即使本帧刚好把最后一个特效播完清空，也必须返回 true 触发最终一帧清屏重绘，杜绝残影残留
    return true;
  }

  render(ctx: CanvasRenderingContext2D, camera: Camera, theme: ThemePalette): void {
    if (!this.enabled || this.effects.length === 0) return;
    for (const e of this.effects) {
      e.render(ctx, camera, theme);
    }
  }

  hasActiveEffects(): boolean {
    return this.effects.length > 0;
  }

  clear(): void {
    this.effects = [];
  }
}
