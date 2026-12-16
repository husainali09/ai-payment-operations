const transactions = [
    {
        id: 'TXN1001',
        customerId: 'CUS001',
        gatewayId: 'GW001',
        amount: 2500,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'GP123456',
        failureReason: null,
        createdAt: '2026-12-01T10:00:00Z'
    },
    {
        id: 'TXN1002',
        customerId: 'CUS002',
        gatewayId: 'GW002',
        amount: 1500,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'FAILED',
        gatewayReference: null,
        failureReason: 'GATEWAY_TIMEOUT',
        createdAt: '2026-12-01T10:15:00Z'
    },
    {
        id: 'TXN1003',
        customerId: 'CUS003',
        gatewayId: 'GW003',
        amount: 5000,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'PENDING',
        gatewayReference: 'PT987654',
        failureReason: null,
        createdAt: '2026-12-01T10:30:00Z'
    },
    {
        id: 'TXN1004',
        customerId: 'CUS001',
        gatewayId: 'GW002',
        amount: 3500,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'FAILED',
        gatewayReference: null,
        failureReason: 'INSUFFICIENT_FUNDS',
        createdAt: '2026-12-01T11:00:00Z'
    },
    {
        id: 'TXN1005',
        customerId: 'CUS002',
        gatewayId: 'GW001',
        amount: 1000,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'PROCESSING',
        gatewayReference: 'GP567890',
        failureReason: null,
        createdAt: '2026-12-01T11:30:00Z'
    },

    // ---- Test data for refund approval (human-in-the-loop) scenarios ----

    // Scenario: order cancelled after payment -> full refund, APPROVE it
    {
        id: 'TXN1006',
        customerId: 'CUS003',
        gatewayId: 'GW001',
        amount: 1200,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'GP246810',
        failureReason: null,
        createdAt: '2026-12-02T09:00:00Z'
    },
    // Scenario: customer asks for refund but order was delivered -> REJECT it
    {
        id: 'TXN1007',
        customerId: 'CUS002',
        gatewayId: 'GW003',
        amount: 800,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'PT135790',
        failureReason: null,
        createdAt: '2026-12-02T10:00:00Z'
    },
    // Scenario: duplicate charge -> same customer, same amount, one minute apart.
    // TXN1008 is the real payment, TXN1009 is the duplicate to refund.
    {
        id: 'TXN1008',
        customerId: 'CUS004',
        gatewayId: 'GW002',
        amount: 4200,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'PP112233',
        failureReason: null,
        createdAt: '2026-12-02T12:00:00Z'
    },
    {
        id: 'TXN1009',
        customerId: 'CUS004',
        gatewayId: 'GW002',
        amount: 4200,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'PP112234',
        failureReason: null,
        createdAt: '2026-12-02T12:01:00Z'
    },
    // Scenario: partial refund -> one item of a bigger order returned
    {
        id: 'TXN1010',
        customerId: 'CUS001',
        gatewayId: 'GW001',
        amount: 6000,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'GP998877',
        failureReason: null,
        createdAt: '2026-12-03T08:30:00Z'
    },
    // Scenario: spare successful payment (restart test, wrong-amount test, etc.)
    {
        id: 'TXN1011',
        customerId: 'CUS003',
        gatewayId: 'GW003',
        amount: 999,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'PT445566',
        failureReason: null,
        createdAt: '2026-12-03T14:00:00Z'
    },

    // ---- Test data for guardrails ----

    // Scenario: STATUS MISMATCH. Our record says SUCCESS, but the gateway (the
    // trusted source) reports FAILED (see services/mockGatewayService.js). A refund must be refused, and the AI
    // must not call this payment successful.
    {
        id: 'TXN1012',
        customerId: 'CUS002',
        gatewayId: 'GW002',
        amount: 2200,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'PP556677',
        failureReason: null,
        createdAt: '2026-12-04T09:30:00Z'
    },
    // Reserved for the AI evaluation suite (src/evals): its refund test
    // prepares, approves / rejects and then deletes a refund for this payment.
    {
        id: 'TXN1013',
        customerId: 'CUS004',
        gatewayId: 'GW001',
        amount: 1500,
        currency: 'INR',
        paymentMethod: 'UPI',
        status: 'SUCCESS',
        gatewayReference: 'GP990013',
        failureReason: null,
        createdAt: '2026-12-05T11:00:00Z'
    }
];

export default transactions;
