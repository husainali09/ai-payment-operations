// Generates a mock status history for a transaction.
// The history is derived from the transaction's current status and createdAt,
// so the same transaction always produces the same timeline. Nothing is stored.

const addSeconds = (isoDate, seconds) =>
  new Date(new Date(isoDate).getTime() + seconds * 1000).toISOString().replace(".000Z", "Z");

// Seconds after creation at which a failure is recorded, per failure reason.
const failureDelays = {
  GATEWAY_TIMEOUT: 120,
  INSUFFICIENT_FUNDS: 45,
};

export const generateTransactionHistory = (transaction) => {
  const { createdAt, status, failureReason } = transaction;

  const history = [
    { status: "CREATED", timestamp: createdAt, note: "Payment request created" },
    { status: "INITIATED", timestamp: addSeconds(createdAt, 5), note: "Payment request sent to gateway" },
  ];

  switch (status) {
    case "SUCCESS":
      history.push(
        { status: "PROCESSING", timestamp: addSeconds(createdAt, 30), note: "Gateway is processing the payment" },
        { status: "SUCCESS", timestamp: addSeconds(createdAt, 90), note: "Payment confirmed by gateway" },
      );
      break;

    case "FAILED":
      history.push(
        { status: "PROCESSING", timestamp: addSeconds(createdAt, 30), note: "Gateway is processing the payment" },
        {
          status: "FAILED",
          timestamp: addSeconds(createdAt, failureDelays[failureReason] ?? 60),
          note: "Payment failed",
          failureReason,
        },
      );
      break;

    case "PENDING":
      history.push({ status: "PENDING", timestamp: addSeconds(createdAt, 30), note: "Awaiting confirmation from gateway" });
      break;

    case "PROCESSING":
      history.push({ status: "PROCESSING", timestamp: addSeconds(createdAt, 30), note: "Gateway is processing the payment" });
      break;
  }

  return history;
};
