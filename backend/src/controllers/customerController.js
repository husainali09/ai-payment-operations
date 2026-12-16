import customers from "../data/customers.js";

export const getAllCustomers = (req, res) => {
  res.json({ success: true, count: customers.length, data: customers });
};

export const getCustomerById = (req, res) => {
  const item = customers.find((entry) => entry.id === req.params.id);

  if (!item) {
    return res.status(404).json({
      success: false,
      message: `Customer with id '${req.params.id}' not found`,
    });
  }

  res.json({ success: true, data: item });
};
