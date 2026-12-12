"use client";

class NotificationAudioPlayer {
  private audio: HTMLAudioElement | null = null;
  private activeOrderIds: Set<string> = new Set();
  private isLoopPlaying: boolean = false;
  private isPlayRequestInFlight: boolean = false;
  private isUnlocked: boolean = false;
  private unlockListenersAttached: boolean = false;

  constructor() {
    if (typeof window !== "undefined") {
      this.initAudio();
      this.ensureUnlockListeners();
    }
  }

  private handleAudioEnded = () => {
    // Fallback in case a browser does not honor loop=true continuously
    if (this.activeOrderIds.size > 0 && this.audio) {
      this.audio.currentTime = 0;
      this.audio.play().catch((err) => {
        console.warn("Audio loop replay blocked:", err);
      });
    }
  };

  private initAudio() {
    try {
      if (!this.audio) {
        this.audio = new Audio("/sounds/mixkit-facility-alarm-sound-999.wav");
        this.audio.preload = "auto";
        this.audio.loop = true;
        this.audio.addEventListener("ended", this.handleAudioEnded);
      }
    } catch (e) {
      console.warn("Audio initialization error:", e);
    }
  }

  private handleUserInteraction = () => {
    if (typeof window === "undefined") return;
    this.initAudio();

    if (this.activeOrderIds.size > 0) {
      this.tryStartPlayback();
      return;
    }

    if (!this.isUnlocked && this.audio && !this.isPlayRequestInFlight) {
      const prevMuted = this.audio.muted;
      this.audio.muted = true;
      const unlockPromise = this.audio.play();
      if (unlockPromise !== undefined) {
        unlockPromise
          .then(() => {
            this.isUnlocked = true;
            if (!this.audio) return;
            this.audio.muted = prevMuted;
            if (this.activeOrderIds.size === 0) {
              this.audio.pause();
              this.audio.currentTime = 0;
            } else {
              this.tryStartPlayback();
            }
          })
          .catch(() => {
            if (this.audio) {
              this.audio.muted = prevMuted;
            }
          });
      }
    }
  };

  public ensureUnlockListeners() {
    if (typeof window === "undefined" || this.unlockListenersAttached) return;
    window.addEventListener("pointerdown", this.handleUserInteraction, { passive: true });
    window.addEventListener("keydown", this.handleUserInteraction, { passive: true });
    this.unlockListenersAttached = true;
  }

  private detachUnlockListeners() {
    if (typeof window === "undefined" || !this.unlockListenersAttached) return;
    window.removeEventListener("pointerdown", this.handleUserInteraction);
    window.removeEventListener("keydown", this.handleUserInteraction);
    this.unlockListenersAttached = false;
  }

  public unlockAudio() {
    this.handleUserInteraction();
  }

  private tryStartPlayback() {
    if (typeof window === "undefined") return;

    try {
      this.initAudio();
      this.ensureUnlockListeners();

      if (!this.audio || this.activeOrderIds.size === 0) return;

      // Avoid restarting or duplicating an already playing loop
      if ((this.isLoopPlaying && !this.audio.paused) || this.isPlayRequestInFlight) {
        return;
      }

      this.audio.loop = true;
      this.audio.muted = false;
      this.audio.currentTime = 0;

      this.isPlayRequestInFlight = true;
      const playPromise = this.audio.play();

      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            this.isPlayRequestInFlight = false;
            this.isUnlocked = true;
            if (this.activeOrderIds.size === 0) {
              this.stopPlayback();
            } else {
              this.isLoopPlaying = true;
            }
          })
          .catch((err) => {
            this.isPlayRequestInFlight = false;
            this.isLoopPlaying = false;
            console.warn("Audio autoplay blocked by browser policy:", err);
          });
      } else {
        this.isPlayRequestInFlight = false;
        this.isLoopPlaying = true;
      }
    } catch (e) {
      this.isPlayRequestInFlight = false;
      this.isLoopPlaying = false;
      console.warn("Failed to play notification audio:", e);
    }
  }

  private stopPlayback() {
    this.isLoopPlaying = false;
    this.isPlayRequestInFlight = false;
    if (this.audio) {
      try {
        this.audio.loop = false;
        this.audio.pause();
        this.audio.currentTime = 0;
      } catch (e) {
        console.warn("Failed to stop notification audio:", e);
      }
    }
  }

  /**
   * Start or maintain repeated notification sound for a newly received unaccepted order.
   */
  public startForOrder(orderId: string) {
    if (!orderId || typeof window === "undefined") return;
    this.activeOrderIds.add(orderId);
    this.tryStartPlayback();
  }

  /**
   * Stop notification sound for a specific order once accepted, rejected, or cancelled.
   * Keeps playing if other unaccepted orders remain active.
   */
  public stopForOrder(orderId: string) {
    if (!orderId) return;
    this.activeOrderIds.delete(orderId);
    if (this.activeOrderIds.size === 0) {
      this.stopPlayback();
    }
  }

  /**
   * Synchronize active unaccepted orders with the latest Firestore state.
   */
  public syncActiveOrders(orderIds: Iterable<string>) {
    this.activeOrderIds = new Set(orderIds);
    if (this.activeOrderIds.size === 0) {
      this.stopPlayback();
    } else {
      this.tryStartPlayback();
    }
  }

  /**
   * Legacy compatibility helper to trigger playback.
   */
  public playNewOrderSound() {
    if (typeof window === "undefined") return;
    if (this.activeOrderIds.size === 0) {
      this.activeOrderIds.add("__manual__");
    }
    this.tryStartPlayback();
  }

  /**
   * Immediately stop all active order notification audio loops.
   */
  public stopAll() {
    this.activeOrderIds.clear();
    this.stopPlayback();
  }

  /**
   * Clean up audio playback and window interaction listeners on unmount or logout.
   */
  public cleanup() {
    this.stopAll();
    this.detachUnlockListeners();
  }
}

export const notificationAudio = new NotificationAudioPlayer();
