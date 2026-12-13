export class Vec2 {
  constructor(
    public readonly x: number,
    public readonly y: number,
  ) {}

  static zero = new Vec2(0, 0);

  clone(): Vec2 {
    return new Vec2(this.x, this.y);
  }

  add(other: Vec2): Vec2 {
    return new Vec2(this.x + other.x, this.y + other.y);
  }

  sub(other: Vec2): Vec2 {
    return new Vec2(this.x - other.x, this.y - other.y);
  }

  mul(s: number): Vec2 {
    return new Vec2(this.x * s, this.y * s);
  }

  get len(): number {
    return Math.hypot(this.x, this.y);
  }

  dist(other: Vec2): number {
    return Math.hypot(this.x - other.x, this.y - other.y);
  }

  norm(): Vec2 {
    const l = this.len;
    return l < 1e-6 ? new Vec2(1, 0) : new Vec2(this.x / l, this.y / l);
  }

  rotateDeg(deg: number): Vec2 {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return new Vec2(this.x * c - this.y * s, this.x * s + this.y * c);
  }
}

export class Rect {
  constructor(
    public readonly x: number,
    public readonly y: number,
    public readonly w: number,
    public readonly h: number,
  ) {}

  get left(): number {
    return this.x;
  }
  get right(): number {
    return this.x + this.w;
  }
  get top(): number {
    return this.y;
  }
  get bottom(): number {
    return this.y + this.h;
  }
  get center(): Vec2 {
    return new Vec2(this.x + this.w / 2, this.y + this.h / 2);
  }
  get leftTop(): Vec2 {
    return new Vec2(this.x, this.y);
  }
  get rightTop(): Vec2 {
    return new Vec2(this.x + this.w, this.y);
  }
  get rightBottom(): Vec2 {
    return new Vec2(this.x + this.w, this.y + this.h);
  }
  get leftBottom(): Vec2 {
    return new Vec2(this.x, this.y + this.h);
  }

  contains(p: Vec2, pad = 0): boolean {
    return p.x >= this.x - pad && p.x <= this.x + this.w + pad && p.y >= this.y - pad && p.y <= this.y + this.h + pad;
  }

  expand(pad: number): Rect {
    return new Rect(this.x - pad, this.y - pad, this.w + pad * 2, this.h + pad * 2);
  }
}

export class RgbaColor {
  constructor(
    public readonly r: number,
    public readonly g: number,
    public readonly b: number,
    public readonly a = 1,
  ) {}

  static transparent = new RgbaColor(0, 0, 0, 0);

  static parse(input: string, fallback = new RgbaColor(59, 130, 246, 1)): RgbaColor {
    const s = String(input || '').trim();
    if (!s) return fallback;
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        const r = parseInt(hex[0] + hex[0], 16);
        const g = parseInt(hex[1] + hex[1], 16);
        const b = parseInt(hex[2] + hex[2], 16);
        return new RgbaColor(r, g, b, 1);
      }
      if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
        return new RgbaColor(r, g, b, a);
      }
    }
    const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
    if (m) {
      return new RgbaColor(Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1);
    }
    return fallback;
  }

  withAlpha(alpha: number): RgbaColor {
    return new RgbaColor(this.r, this.g, this.b, Math.max(0, Math.min(1, alpha)));
  }

  mix(other: RgbaColor, t: number): RgbaColor {
    const k = Math.max(0, Math.min(1, t));
    return new RgbaColor(
      Math.round(this.r + (other.r - this.r) * k),
      Math.round(this.g + (other.g - this.g) * k),
      Math.round(this.b + (other.b - this.b) * k),
      this.a + (other.a - this.a) * k,
    );
  }

  toCss(): string {
    return `rgba(${Math.round(this.r)}, ${Math.round(this.g)}, ${Math.round(this.b)}, ${this.a.toFixed(3)})`;
  }
}

/** 线段 AB 与线段 CD 的交点，无交点返回 null */
export function segmentIntersection(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const r = b.sub(a);
  const s = d.sub(c);
  const denom = r.x * s.y - r.y * s.x;
  if (Math.abs(denom) < 1e-8) return null;
  const qp = c.sub(a);
  const t = (qp.x * s.y - qp.y * s.x) / denom;
  const u = (qp.x * r.y - qp.y * r.x) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return new Vec2(a.x + t * r.x, a.y + t * r.y);
  }
  return null;
}

/** 采样三次贝塞尔曲线为折线段，用于右键切割刀精确相交检测 */
export function sampleCubicBezier(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, steps = 16): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x;
    const y = mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y;
    pts.push(new Vec2(x, y));
  }
  return pts;
}

/** 线段与折线的首个交点 */
export function segmentPolylineHit(a: Vec2, b: Vec2, poly: Vec2[]): Vec2 | null {
  for (let i = 0; i < poly.length - 1; i++) {
    const hit = segmentIntersection(a, b, poly[i], poly[i + 1]);
    if (hit) return hit;
  }
  return null;
}

/** 线段与矩形的交点列表（用于 EntitySplitEffect：穿过=2 点，停内部=[入点, 内部点]） */
export function segmentRectCutPoints(rect: Rect, a: Vec2, b: Vec2): Vec2[] | null {
  const corners = [rect.leftTop, rect.rightTop, rect.rightBottom, rect.leftBottom];
  const hits: Vec2[] = [];
  for (let k = 0; k < 4; k++) {
    const p = segmentIntersection(a, b, corners[k], corners[(k + 1) % 4]);
    if (p) {
      // 去重过近角点
      if (!hits.some((h) => h.dist(p) < 0.5)) hits.push(p);
    }
  }
  if (hits.length >= 2) return [hits[0], hits[1]];
  if (hits.length === 1) {
    const inner = rect.contains(b) ? b : rect.contains(a) ? a : null;
    if (inner) return [hits[0], inner];
  }
  return null;
}

export function easeOutQuint(t: number): number {
  const u = Math.max(0, Math.min(1, t)) - 1;
  return 1 + u * u * u * u * u;
}

export function easeOutCubic(t: number): number {
  const u = Math.max(0, Math.min(1, t)) - 1;
  return 1 + u * u * u;
}
