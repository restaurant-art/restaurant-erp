// A lost response may have already changed stock. Resolve the earlier attempt
// before replacing it; only a definitive rejection permits a corrected body.
export async function submitPurchaseReturn({ previous, current, send, retain }) {
  if (previous) {
    try {
      const recovered = await send(previous.payload);
      if (!recovered) throw new Error("Restore the stock connection before recovering this supplier return.");
      retain(null);
      return recovered;
    } catch (error) {
      if (!error.returnRejected) throw error;
      retain(null);
    }
  }
  retain(current);
  try {
    const result = await send(current.payload);
    retain(null);
    return result;
  } catch (error) {
    if (error.returnRejected) retain(null);
    throw error;
  }
}
