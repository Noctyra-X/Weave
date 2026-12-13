import { Rect, Vec2 } from './math';

/**
 * 60Hz 平滑阻尼相机：支持鼠标指针定点缩放、丝滑视角适配与世界/屏幕坐标互转。
 * 灵感移植自 Project-Graph 的 Camera 缩放阻尼曲线。
 */
export class Camera {
  /** 屏幕中心对应的世界坐标 */
  public location: Vec2 = new Vec2(0, 0);
  public targetLocation: Vec2 = new Vec2(0, 0);
  public currentScale = 1;
  public targetScale = 1;

  public minScale = 0.2;
  public maxScale = 2.6;

  private zoomAnchorWorld: Vec2 | null = null;
  private zoomAnchorScreen: Vec2 | null = null;
  private viewportW = 800;
  private viewportH = 600;

  setViewport(width: number, height: number): void {
    this.viewportW = Math.max(1, width);
    this.viewportH = Math.max(1, height);
  }

  getViewport(): { width: number; height: number } {
    return { width: this.viewportW, height: this.viewportH };
  }

  worldToScreen(world: Vec2): Vec2 {
    return new Vec2(
      (world.x - this.location.x) * this.currentScale + this.viewportW / 2,
      (world.y - this.location.y) * this.currentScale + this.viewportH / 2,
    );
  }

  screenToWorld(screen: Vec2): Vec2 {
    return new Vec2(
      (screen.x - this.viewportW / 2) / this.currentScale + this.location.x,
      (screen.y - this.viewportH / 2) / this.currentScale + this.location.y,
    );
  }

  worldRectToScreen(rect: Rect): Rect {
    const tl = this.worldToScreen(rect.leftTop);
    return new Rect(tl.x, tl.y, rect.w * this.currentScale, rect.h * this.currentScale);
  }

  /** 即时平移（拖动画布时无滞后感） */
  panByScreenDelta(dxScreen: number, dyScreen: number): void {
    const dxWorld = dxScreen / this.currentScale;
    const dyWorld = dyScreen / this.currentScale;
    this.location = new Vec2(this.location.x - dxWorld, this.location.y - dyWorld);
    this.targetLocation = this.location.clone();
    this.zoomAnchorWorld = null;
    this.zoomAnchorScreen = null;
  }

  /** 滚轮缩放：以鼠标所在屏幕位置为锚点，阻尼趋近目标倍率 */
  zoomAtScreenPoint(screenPt: Vec2, factor: number): void {
    const nextTarget = Math.max(this.minScale, Math.min(this.maxScale, this.targetScale * factor));
    if (Math.abs(nextTarget - this.targetScale) < 1e-4) return;
    this.zoomAnchorWorld = this.screenToWorld(screenPt);
    this.zoomAnchorScreen = screenPt.clone();
    this.targetScale = nextTarget;
  }

  setTargetZoom(scale: number): void {
    this.zoomAnchorWorld = null;
    this.zoomAnchorScreen = null;
    this.targetScale = Math.max(this.minScale, Math.min(this.maxScale, scale));
  }

  /** 平滑聚焦到给定世界坐标 */
  focusOn(worldCenter: Vec2, scale?: number): void {
    this.zoomAnchorWorld = null;
    this.zoomAnchorScreen = null;
    this.targetLocation = worldCenter.clone();
    if (scale !== undefined) {
      this.targetScale = Math.max(this.minScale, Math.min(this.maxScale, scale));
    }
  }

  /** 若目标矩形超出视口安全区，平滑平移相机将其带入视野内（连按 Tab/Enter 连续建节点时不跑出屏幕） */
  ensureWorldRectVisible(rect: Rect, marginRight = 140, marginOther = 96): void {
    const tl = this.worldToScreen(rect.leftTop);
    const br = this.worldToScreen(rect.rightBottom);
    let shiftScreenX = 0;
    let shiftScreenY = 0;

    if (br.x > this.viewportW - marginRight) {
      shiftScreenX = br.x - (this.viewportW - marginRight);
    } else if (tl.x < marginOther) {
      shiftScreenX = tl.x - marginOther;
    }

    if (br.y > this.viewportH - marginOther) {
      shiftScreenY = br.y - (this.viewportH - marginOther);
    } else if (tl.y < marginOther) {
      shiftScreenY = tl.y - marginOther;
    }

    if (shiftScreenX !== 0 || shiftScreenY !== 0) {
      this.zoomAnchorWorld = null;
      this.zoomAnchorScreen = null;
      this.targetLocation = new Vec2(
        this.targetLocation.x + shiftScreenX / this.currentScale,
        this.targetLocation.y + shiftScreenY / this.currentScale,
      );
    }
  }

  /** 自适应框选全部节点 */
  fitToRects(rects: Rect[], padding = 72, instant = false): void {
    if (rects.length === 0) {
      this.targetLocation = new Vec2(0, 0);
      this.targetScale = 1;
      if (instant) {
        this.location = this.targetLocation.clone();
        this.currentScale = this.targetScale;
      }
      return;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const r of rects) {
      if (r.left < minX) minX = r.left;
      if (r.top < minY) minY = r.top;
      if (r.right > maxX) maxX = r.right;
      if (r.bottom > maxY) maxY = r.bottom;
    }

    const contentW = Math.max(120, maxX - minX);
    const contentH = Math.max(80, maxY - minY);
    const availW = Math.max(160, this.viewportW - padding * 2);
    const availH = Math.max(120, this.viewportH - padding * 2);

    const fitScale = Math.min(availW / contentW, availH / contentH, 1.15);
    this.zoomAnchorWorld = null;
    this.zoomAnchorScreen = null;
    this.targetScale = Math.max(this.minScale, Math.min(this.maxScale, fitScale));
    this.targetLocation = new Vec2((minX + maxX) / 2, (minY + maxY) / 2);

    if (instant) {
      this.location = this.targetLocation.clone();
      this.currentScale = this.targetScale;
    }
  }

  /** 60Hz 阻尼更新，返回是否仍在动画中 */
  tick(dtSeconds: number): boolean {
    const dt = Math.min(0.05, Math.max(0.001, dtSeconds));
    const scaleAlpha = 1 - Math.exp(-14 * dt);
    const moveAlpha = 1 - Math.exp(-12 * dt);
    let moving = false;

    const ds = this.targetScale - this.currentScale;
    if (Math.abs(ds) > 0.0008) {
      this.currentScale += ds * scaleAlpha;
      moving = true;
      if (this.zoomAnchorWorld && this.zoomAnchorScreen) {
        // 保持锚点世界坐标始终固定在鼠标屏幕坐标下方
        const nextLocX =
          this.zoomAnchorWorld.x - (this.zoomAnchorScreen.x - this.viewportW / 2) / this.currentScale;
        const nextLocY =
          this.zoomAnchorWorld.y - (this.zoomAnchorScreen.y - this.viewportH / 2) / this.currentScale;
        this.location = new Vec2(nextLocX, nextLocY);
        this.targetLocation = this.location.clone();
      }
    } else if (this.currentScale !== this.targetScale) {
      this.currentScale = this.targetScale;
      if (this.zoomAnchorWorld && this.zoomAnchorScreen) {
        const nextLocX =
          this.zoomAnchorWorld.x - (this.zoomAnchorScreen.x - this.viewportW / 2) / this.currentScale;
        const nextLocY =
          this.zoomAnchorWorld.y - (this.zoomAnchorScreen.y - this.viewportH / 2) / this.currentScale;
        this.location = new Vec2(nextLocX, nextLocY);
        this.targetLocation = this.location.clone();
      }
      this.zoomAnchorWorld = null;
      this.zoomAnchorScreen = null;
    }

    if (!this.zoomAnchorWorld) {
      const dx = this.targetLocation.x - this.location.x;
      const dy = this.targetLocation.y - this.location.y;
      if (Math.abs(dx) > 0.4 || Math.abs(dy) > 0.4) {
        this.location = new Vec2(
          this.location.x + dx * moveAlpha,
          this.location.y + dy * moveAlpha,
        );
        moving = true;
      } else {
        this.location = this.targetLocation.clone();
      }
    }

    return moving;
  }
}
