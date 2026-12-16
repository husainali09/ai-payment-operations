import gateways from "../data/gateways.js";
import { getGatewayStatus, getGatewayTransactionStatus } from "../services/mockGatewayService.js";

export const getAllGateways = (req, res) => {
  res.json({ success: true, count: gateways.length, data: gateways });
};

export const getGatewayById = (req, res) => {
  const item = gateways.find((entry) => entry.id === req.params.id);

  if (!item) {
    return res.status(404).json({
      success: false,
      message: `Gateway with id '${req.params.id}' not found`,
    });
  }

  res.json({ success: true, data: item });
};

export const getGatewayHealthStatus = (req, res) => {
  const status = getGatewayStatus(req.params.id);

  if (!status) {
    return res.status(404).json({
      success: false,
      message: `Gateway with id '${req.params.id}' not found`,
    });
  }

  res.json({ success: true, data: status });
};

export const getGatewayPaymentStatus = (req, res) => {
  const status = getGatewayTransactionStatus(req.params.transactionId);

  if (!status) {
    return res.status(404).json({
      success: false,
      message: `Transaction with id '${req.params.transactionId}' not found`,
    });
  }

  res.json({ success: true, data: status });
};
