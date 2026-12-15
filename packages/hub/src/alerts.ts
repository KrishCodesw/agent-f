export interface Alert {
  alertId: string;
  alertname: string;
  severity: string;
  status: "firing" | "resolved";
  summary: string;
  startedAt: string;
  resolvedAt: string | null;
}

export class AlertsManager {
  private readonly alerts = new Map<string, Alert>();
  private readonly subscribers = new Set<(alerts: Alert[]) => void>();

  firing(): Alert[] {
    return Array.from(this.alerts.values()).filter((alert) => alert.status === "firing");
  }

  all(): Alert[] {
    return Array.from(this.alerts.values());
  }

  subscribe(callback: (alerts: Alert[]) => void): () => void {
    this.subscribers.add(callback);
    callback(this.all());
    return () => {
      this.subscribers.delete(callback);
    };
  }

  private notify(): void {
    const current = this.all();
    for (const callback of this.subscribers) callback(current);
  }

  setAlert(alert: Alert): void {
    this.alerts.set(alert.alertId, alert);
    this.notify();
  }

  resolveAlert(alertId: string): void {
    const alert = this.alerts.get(alertId);
    if (!alert) return;
    this.alerts.set(alertId, { ...alert, status: "resolved", resolvedAt: new Date().toISOString() });
    this.notify();
  }
}
