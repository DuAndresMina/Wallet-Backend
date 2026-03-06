import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import prisma from '../lib/prisma.js';
import { getRateByDate, getLatestRate } from '../services/exchangeRateService.js';
import { getIncomeAllocations } from '../services/allocationService.js';

const router = Router();

// Validation middleware
const validateIncome = [
    body('amount').isNumeric().withMessage('Amount must be a number'),
    body('currency').isIn(['COP', 'USD']).withMessage('Currency must be COP or USD'),
    body('income_date').isISO8601().withMessage('Invalid date format'),
    body('name').notEmpty().withMessage('Name is required')
];

// GET /api/incomes - List all incomes
router.get('/', async (req, res, next) => {
    try {
        const { currency, from, to, sort = 'income_date', order = 'desc' } = req.query;

        const where = {
            user_id: req.user.id
        };

        if (currency) {
            where.currency = currency;
        }
        if (from || to) {
            where.income_date = {};
            if (from) where.income_date.gte = new Date(from);
            if (to) where.income_date.lte = new Date(to);
        }

        const data = await prisma.income.findMany({
            where,
            orderBy: {
                [sort]: order
            }
        });

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// GET /api/incomes/with-balance - Get incomes with available balance > 0
router.get('/with-balance', async (req, res, next) => {
    try {
        const { currency } = req.query;

        const where = {
            user_id: req.user.id,
            available_balance: {
                gt: 0
            }
        };

        if (currency) {
            where.currency = currency;
        }

        const data = await prisma.income.findMany({
            where,
            orderBy: {
                income_date: 'asc'
            }
        });

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// GET /api/incomes/:id - Get single income
router.get('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        const data = await prisma.income.findFirst({
            where: {
                id,
                user_id: req.user.id
            }
        });

        if (!data) {
            return res.status(404).json({ error: 'Income not found' });
        }

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// GET /api/incomes/:id/allocations - Get allocations for an income
router.get('/:id/allocations', async (req, res, next) => {
    try {
        const { id } = req.params;
        // Verify ownership first
        const income = await prisma.income.findFirst({
            where: { id, user_id: req.user.id }
        });

        if (!income) {
            return res.status(404).json({ error: 'Income not found' });
        }

        const allocations = await getIncomeAllocations(null, id); // We'll need to update allocationService to use Prisma or handle null supabase client
        res.json(allocations);
    } catch (error) {
        next(error);
    }
});

// POST /api/incomes - Create new income
router.post('/', validateIncome, async (req, res, next) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const { amount, currency, income_date, name, notes } = req.body;

        // Get exchange rate for the income date
        let exchangeRate = null;
        if (currency === 'USD') {
            const rate = await getRateByDate(income_date) || await getLatestRate();
            exchangeRate = rate?.usd_to_cop || null;
        }

        const data = await prisma.income.create({
            data: {
                amount,
                currency,
                income_date: new Date(income_date),
                name,
                notes: notes || null,
                exchange_rate_at_creation: exchangeRate,
                available_balance: amount,
                user_id: req.user.id
            }
        });

        res.status(201).json(data);
    } catch (error) {
        next(error);
    }
});

// PUT /api/incomes/:id - Update income
router.put('/:id', validateIncome, async (req, res, next) => {
    try {
        const { id } = req.params;
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const { amount, currency, income_date, name, notes } = req.body;

        // Update with ownership check
        const data = await prisma.income.updateMany({
            where: {
                id,
                user_id: req.user.id
            },
            data: {
                amount,
                currency,
                income_date: new Date(income_date),
                name,
                notes: notes || null
            }
        });

        if (data.count === 0) {
            return res.status(404).json({ error: 'Income not found' });
        }

        // Fetch the updated record
        const updated = await prisma.income.findUnique({
            where: { id }
        });

        res.json(updated);
    } catch (error) {
        next(error);
    }
});

// DELETE /api/incomes/:id - Delete income
router.delete('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        const deleteResult = await prisma.income.deleteMany({
            where: {
                id,
                user_id: req.user.id
            }
        });

        if (deleteResult.count === 0) {
            return res.status(404).json({ error: 'Income not found' });
        }

        res.status(204).send();
    } catch (error) {
        next(error);
    }
});


export default router;
