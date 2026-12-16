// Operations employees and their roles (simulated: there is no login in this
// project, so the frontend picks who is acting). Used by the refund approval rules.
//   OPS_MANAGER  may approve any refund and reject any refund
//   OPS_AGENT    may approve refunds up to the limit in employeeService.js, and reject any
//   VIEWER       may look, but not decide
const employees = [
    { id: 'EMP001', name: 'Asha Rao', role: 'OPS_MANAGER' },
    { id: 'EMP002', name: 'Ravi Kumar', role: 'OPS_AGENT' },
    { id: 'EMP003', name: 'Meera Shah', role: 'OPS_AGENT' },
    { id: 'EMP004', name: 'Karan Mehta', role: 'VIEWER' }
];

export default employees;
