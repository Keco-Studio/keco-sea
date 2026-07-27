/** Keyboard, mouse-look and the handful of one-shot actions the game asks for. */
export class Input {
  private down = new Set<string>();
  private pressedThisFrame = new Set<string>();
  /** -1..1 across the window, used to swing the view like a spyglass */
  lookX = 0;
  lookY = 0;
  zoom = 1;
  private targetZoom = 1;

  constructor(el: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (!this.down.has(k)) this.pressedThisFrame.add(k);
      this.down.add(k);
      if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.down.clear());

    el.addEventListener('mousemove', (e) => {
      const r = el.getBoundingClientRect();
      this.lookX = ((e.clientX - r.left) / r.width) * 2 - 1;
      this.lookY = ((e.clientY - r.top) / r.height) * 2 - 1;
    });
    el.addEventListener(
      'wheel',
      (e) => {
        this.targetZoom = Math.min(2.6, Math.max(0.55, this.targetZoom * (1 + Math.sign(e.deltaY) * 0.12)));
        e.preventDefault();
      },
      { passive: false },
    );
    el.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.pressedThisFrame.add('mouse-left');
      if (e.button === 2) this.pressedThisFrame.add('mouse-right');
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  held(...keys: string[]): boolean {
    return keys.some((k) => this.down.has(k));
  }

  pressed(...keys: string[]): boolean {
    return keys.some((k) => this.pressedThisFrame.has(k));
  }

  endFrame(dt: number): void {
    this.pressedThisFrame.clear();
    this.zoom += (this.targetZoom - this.zoom) * Math.min(1, dt * 8);
  }
}
