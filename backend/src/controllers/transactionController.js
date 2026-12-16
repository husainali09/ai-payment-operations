import transactions from "../data/transactions.js";
import customers from "../data/customers.js";
import { generateTransactionHistory } from "../services/transactionHistoryService.js";

const findTransaction = (id) => transactions.find((entry) => entry.id === id);

const transactionNotFound = (res, id) =>
  res.status(404).json({
    success: false,
    message: `Transaction with id '${id}' not found`,
  });

export const getAllTransactions = (req, res) => {
  res.json({ success: true, count: transactions.length, data: transactions });
};

export const getTransactionById = (req, res) => {
  const item = findTransaction(req.params.id);
  if (!item) return transactionNotFound(res, req.params.id);

  res.json({ success: true, data: item });
};

export const getTransactionHistory = (req, res) => {
  const transaction = findTransaction(req.params.id);
  if (!transaction) return transactionNotFound(res, req.params.id);

  res.json({
    success: true,
    data: {
      transactionId: transaction.id,
      currentStatus: transaction.status,
      history: generateTransactionHistory(transaction),
    },
  });
};

export const getTransactionCustomer = (req, res) => {
  const transaction = findTransaction(req.params.id);
  if (!transaction) return transactionNotFound(res, req.params.id);

  const customer = customers.find((entry) => entry.id === transaction.customerId);
  if (!customer) {
    return res.status(404).json({
      success: false,
      message: `Customer '${transaction.customerId}' for transaction '${transaction.id}' not found`,
    });
  }

  res.json({ success: true, data: customer });
};
