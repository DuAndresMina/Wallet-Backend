import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import prisma from '../lib/prisma.js';
import { allocateFIFO, createAllocations, reverseAllocations, getExpenseAllocations } from '../services/allocationService.js';

const router = Router();

// Validation middleware
const validateExpense = [
    body('amount').isNumeric().withMessage('Amount must be a number'),
    body('currency').isIn(['COP', 'USD']).withMessage('Currency must be COP or USD'),
    body('expense_date').isISO8601().withMessage('Invalid date format'),
    body('category_id').isUUID().withMessage('Valid category ID is required')
];

// GET /api/expenses - List all expenses
router.get('/', async (req, res, next) => {
    try {
        const {
            category_id,
            from,
            to,
            type,
            sort = 'expense_date',
            order = 'desc',
            limit = 50,
            offset = 0
        } = req.query;

        const where = {
            user_id: req.user.id
        };

        if (category_id) {
            where.category_id = category_id;
        }
        if (from || to) {
            where.expense_date = {};
            if (from) where.expense_date.gte = new Date(from);
            if (to) where.expense_date.lte = new Date(to);
        }
        if (type) {
            where.type = type;
        } else {
            // By default, only show regular expenses (not refunds/corrections)
            where.type = 'expense';
        }

        const [data, total] = await Promise.all([
            prisma.expense.findMany({
                where,
                include: {
                    category: {
                        select: { id: true, name: true, icon: true, color: true }
                    }
                },
                orderBy: {
                    [sort]: order
                },
                take: parseInt(limit),
                skip: parseInt(offset)
            }),
            prisma.expense.count({ where })
        ]);

        res.json({ data, total });
    } catch (error) {
        next(error);
    }
});

// GET /api/expenses/:id - Get single expense with allocations
router.get('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        const data = await prisma.expense.findFirst({
            where: {
                id,
                user_id: req.user.id
            },
            include: {
                category: {
                    select: { id: true, name: true, icon: true, color: true }
                }
            }
        });

        if (!data) {
            return res.status(404).json({ error: 'Expense not found' });
        }

        // Get allocations
        const allocations = await getExpenseAllocations(null, id);

        res.json({ ...data, allocations });
    } catch (error) {
        next(error);
    }
});

// POST /api/expenses - Create new expense
router.post('/', validateExpense, async (req, res, next) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const {
            amount,
            currency,
            expense_date,
            category_id,
            notes,
            allocation_mode = 'fifo', // 'fifo', 'manual'
            manual_allocations // Array of { income_id, amount_allocated }
        } = req.body;

        // Use a transaction to ensure expense and balance updates are atomic
        const result = await prisma.$transaction(async (tx) => {
            // Create the expense
            const expense = await tx.expense.create({
                data: {
                    amount,
                    currency,
                    expense_date: new Date(expense_date),
                    category_id,
                    notes: notes || null,
                    type: 'expense',
                    user_id: req.user.id
                }
            });

            // Calculate allocations
            let allocations;
            if (allocation_mode === 'manual' && manual_allocations) {
                const totalAllocated = manual_allocations.reduce((sum, a) => sum + Number(a.amount_allocated), 0);
                if (Math.abs(totalAllocated - amount) > 0.01) {
                    throw new Error(`Allocations sum (${totalAllocated}) doesn't match expense amount (${amount})`);
                }

                allocations = manual_allocations.map(a => ({
                    expense_id: expense.id,
                    income_id: a.income_id,
                    amount_allocated: a.amount_allocated,
                    currency
                }));
            } else {
                // FIFO allocation - We need to pass the transaction client or use a simplified version here
                // For simplicity, we'll use the service but it won't be in the same transaction unless refactored deeper.
                // However, we can use the service outside or pass tx if refactored.
                // Let's assume for now we call it but we'll have to be careful.
                allocations = await allocateFIFO(req.user.id, expense.id, amount, currency, tx);
            }

            // Create allocations and update balances within the same transaction
            await createAllocations(allocations, tx);

            return expense;
        });

        // Return expense with allocations
        const expenseAllocations = await getExpenseAllocations(null, result.id);

        res.status(201).json({ ...result, allocations: expenseAllocations });
    } catch (error) {
        next(error);
    }
});

// POST /api/expenses/:id/refund - Create a refund for an expense
router.post('/:id/refund', async (req, res, next) => {
    try {
        const { id } = req.params;
        const { amount, notes } = req.body;

        // Get original expense
        const originalExpense = await prisma.expense.findFirst({
            where: { id, user_id: req.user.id }
        });

        if (!originalExpense) {
            return res.status(404).json({ error: 'Expense not found' });
        }

        const refundAmount = amount || Number(originalExpense.amount);

        // Use a transaction for refund and reversal
        const refund = await prisma.$transaction(async (tx) => {
            // Create refund record
            const refundRecord = await tx.expense.create({
                data: {
                    amount: -refundAmount,
                    currency: originalExpense.currency,
                    expense_date: new Date(),
                    category_id: originalExpense.category_id,
                    notes: notes || `Reembolso de gasto del ${originalExpense.expense_date}`,
                    type: 'refund',
                    original_expense_id: id,
                    user_id: req.user.id
                }
            });

            // Reverse allocations (restore income balances)
            await reverseAllocations(id, tx);

            return refundRecord;
        });

        res.status(201).json(refund);
    } catch (error) {
        next(error);
    }
});

// POST /api/expenses/:id/correction - Create a correction for an expense
router.post('/:id/correction', async (req, res, next) => {
    try {
        const { id } = req.params;
        const { new_amount, new_category_id, notes } = req.body;

        // Get original expense
        const originalExpense = await prisma.expense.findFirst({
            where: { id, user_id: req.user.id }
        });

        if (!originalExpense) {
            return res.status(404).json({ error: 'Expense not found' });
        }

        const result = await prisma.$transaction(async (tx) => {
            // Reverse original allocations
            await reverseAllocations(id, tx);

            // Create correction record
            const correction = await tx.expense.create({
                data: {
                    amount: new_amount || originalExpense.amount,
                    currency: originalExpense.currency,
                    expense_date: originalExpense.expense_date,
                    category_id: new_category_id || originalExpense.category_id,
                    notes: notes || `Corrección de gasto original`,
                    type: 'correction',
                    original_expense_id: id,
                    user_id: req.user.id
                }
            });

            // Create new allocations for corrected amount
            const allocations = await allocateFIFO(
                req.user.id,
                correction.id,
                Number(correction.amount),
                correction.currency,
                tx
            );
            await createAllocations(allocations, tx);

            return correction;
        });

        const expenseAllocations = await getExpenseAllocations(null, result.id);

        res.status(201).json({ ...result, allocations: expenseAllocations });
    } catch (error) {
        next(error);
    }
});

// DELETE /api/expenses/:id - Delete an expense
router.delete('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        // 1. Check if expense exists
        const expense = await prisma.expense.findFirst({
            where: { id, user_id: req.user.id }
        });

        if (!expense) {
            return res.status(404).json({ error: 'Expense not found' });
        }

        await prisma.$transaction(async (tx) => {
            // 2. Check for linked items (refunds/corrections)
            const linkedExpenses = await tx.expense.findMany({
                where: { original_expense_id: id },
                select: { id: true, type: true }
            });

            const hasRefunds = linkedExpenses.some(e => e.type === 'refund' || e.type === 'correction');

            if (hasRefunds) {
                console.log(`Expense ${id} has refunds/corrections. Deleting them first...`);
                // Delete linked expenses
                await tx.expense.deleteMany({
                    where: { original_expense_id: id }
                });
            } else {
                console.log(`No refunds found for ${id}. Restoring allocations...`);
                await reverseAllocations(id, tx);
            }

            // 3. Clean up allocations explicitly
            await tx.expenseAllocation.deleteMany({
                where: { expense_id: id }
            });

            // 4. Delete the expense
            await tx.expense.delete({
                where: { id }
            });
        });

        res.json({ message: 'Expense and related records deleted successfully' });
    } catch (error) {
        next(error);
    }
});

export default router;
