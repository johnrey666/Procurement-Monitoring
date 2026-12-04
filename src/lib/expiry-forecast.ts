export type ExpiryForecastBatch = {
  id: number;
  quantity: number;
  daysUntilExpiry: number | null;
};

export function forecastBatchRisk(batches: readonly ExpiryForecastBatch[], averageMonthly: number) {
  const remaining = new Map(batches.map((batch) => [batch.id, batch.quantity]));
  const atRisk = new Map<number, number>();
  const dailyUsage = Math.max(0, averageMonthly) / 30;
  let elapsedDays = 0;

  const consume = (quantity: number) => {
    let remainingUsage = quantity;
    for (const batch of batches) {
      if (remainingUsage <= 0) break;
      const available = remaining.get(batch.id) ?? 0;
      const used = Math.min(available, remainingUsage);
      remaining.set(batch.id, available - used);
      remainingUsage -= used;
    }
  };

  for (const batch of batches) {
    const days = batch.daysUntilExpiry;
    if (days === null) continue;

    if (days < 0) {
      atRisk.set(batch.id, batch.quantity);
      remaining.set(batch.id, 0);
      continue;
    }

    consume(dailyUsage * Math.max(0, days - elapsedDays));
    elapsedDays = Math.max(elapsedDays, days);
    atRisk.set(batch.id, remaining.get(batch.id) ?? 0);
    remaining.set(batch.id, 0);
  }

  return atRisk;
}
