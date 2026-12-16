// Investigation tickets the AI can open for the operations team (for example
// a gateway problem to escalate). Creating a ticket moves no money, so the AI
// may do it without approval. An open ticket for the same transaction and
// category is reused instead of creating a duplicate.

import { randomUUID } from "node:crypto";
import { pool, SCHEMA } from "../db/database.js";

const toTicket = (row) => ({
  id: row.id,
  threadId: row.thread_id,
  transactionId: row.transaction_id,
  customerId: row.customer_id,
  category: row.category,
  priority: row.priority,
  title: row.title,
  description: row.description,
  status: row.status,
  createdAt: row.created_at,
});

export const createTicket = async ({ threadId, transactionId, customerId, category, priority, title, description }) => {
  if (transactionId) {
    const { rows } = await pool.query(
      `SELECT * FROM ${SCHEMA}.investigation_tickets WHERE transaction_id = $1 AND category = $2 AND status = 'OPEN'`,
      [transactionId, category],
    );
    if (rows.length) return { ticket: toTicket(rows[0]), alreadyExisted: true };
  }

  const id = `TCK-${randomUUID().slice(0, 8).toUpperCase()}`;
  const { rows } = await pool.query(
    `INSERT INTO ${SCHEMA}.investigation_tickets
       (id, thread_id, transaction_id, customer_id, category, priority, title, description)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [id, threadId, transactionId ?? null, customerId ?? null, category, priority, title, description],
  );
  return { ticket: toTicket(rows[0]), alreadyExisted: false };
};

export const getTickets = async () => {
  const { rows } = await pool.query(`SELECT * FROM ${SCHEMA}.investigation_tickets ORDER BY created_at DESC`);
  return rows.map(toTicket);
};
