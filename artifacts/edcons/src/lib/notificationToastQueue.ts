/** A bounded FIFO for attention events. Persisted bell history remains the
 * source of truth; duplicate SSE deliveries never repeat a popup. */
export class NotificationToastQueue<T extends { id: number }> {
  private pending: T[] = [];
  private seen = new Set<number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private overflow = 0;
  constructor(
    private show: (event: T) => void,
    private showOverflow: (count: number) => void,
    private delay = 6500,
    private capacity = 100,
  ) {}
  enqueue(event: T) {
    if (
      !Number.isSafeInteger(event.id) ||
      event.id < 1 ||
      this.seen.has(event.id)
    )
      return;
    this.seen.add(event.id);
    if (this.seen.size > 500)
      this.seen.delete(this.seen.values().next().value!);
    if (this.pending.length >= this.capacity) {
      this.overflow++;
      return;
    }
    this.pending.push(event);
    this.drain();
  }
  private drain() {
    if (this.timer) return;
    const event = this.pending.shift();
    if (!event && !this.overflow) return;
    if (event) this.show(event);
    else {
      const count = this.overflow;
      this.overflow = 0;
      this.showOverflow(count);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.drain();
    }, this.delay);
  }
  clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
    this.seen.clear();
    this.overflow = 0;
  }
}
