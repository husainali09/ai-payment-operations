import transactions from "../data/transactions.js";

// PROCESSING is still in flight, so it is counted as pending.
const PENDING_STATUSES = ["PENDING", "PROCESSING"];

export const getDashboardSummary = (req, res) => {
  const byStatus = transactions.reduce((counts, { status }) => {
    counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  }, {});

  res.json({
    success: true,
    data: {
      totalTransactions: transactions.length,
      successful: byStatus.SUCCESS ?? 0,
      failed: byStatus.FAILED ?? 0,
      pending: PENDING_STATUSES.reduce((sum, s) => sum + (byStatus[s] ?? 0), 0),
      byStatus,
    },
  });
};
