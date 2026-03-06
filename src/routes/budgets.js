import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import prisma from '../lib/prisma.js';
import { getLatestRate } from '../services/exchangeRateService.js';

const router = Router();

// GET /api/budgets - List all budgets
router.get('/', async (req, res, next) => {
    try {
        const { month, year } = req.query;

        const where = {
            user_id: req.user.id
        };

        if (month) {
            where.month = parseInt(month);
        }
        if (year) {
            where.year = parseInt(year);
        }

        const data = await prisma.budget.findMany({
            where,
            include: {
                category: { select: { id: true, name: true, icon: true, color: true } },
                income: { select: { id: true, name: true } }
            },
            orderBy: { created_at: 'desc' }
        });

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// GET /api/budgets/current - Get current month budgets with spending
router.get('/current', async (req, res, next) => {
    try {
        const now = new Date();
        const currentMonth = now.getMonth() + 1;
        const currentYear = now.getFullYear();

        // Get budgets for current month
        const budgets = await prisma.budget.findMany({
            where: {
                user_id: req.user.id,
                month: currentMonth,
                year: currentYear
            },
            include: {
                category: { select: { id: true, name: true, icon: true, color: true } },
                income: { select: { id: true, name: true } }
            }
        });

        // Get latest exchange rate
        const latestRate = await getLatestRate();
        const usdToCop = Number(latestRate?.usd_to_cop || 4000);

        // Get spending per category and income source for current month
        const monthStart = new Date(currentYear, currentMonth - 1, 1);
        const monthEnd = new Date(currentYear, currentMonth, 0, 23, 59, 59, 999);

        const spending = await prisma.expense.findMany({
            where: {
                user_id: req.user.id,
                type: 'expense',
                expense_date: {
                    gte: monthStart,
                    lte: monthEnd
                }
            },
            include: {
                allocations: {
                    select: { income_id: true, amount_allocated: true, currency: true }
                }
            }
        });

        // Calculate spending map
        const spendingMap = {}; // key: category_id, value: { total: {COP, USD}, byIncome: { income_id: {COP, USD} } }

        for (const expense of spending) {
            if (!spendingMap[expense.category_id]) {
                spendingMap[expense.category_id] = {
                    total: { COP: 0, USD: 0 },
                    byIncome: {}
                };
            }

            // Update total spending for this category (Global budget usage)
            spendingMap[expense.category_id].total[expense.currency] += Number(expense.amount);

            // Update spending per income source (Source-specific budget usage)
            if (expense.allocations && expense.allocations.length > 0) {
                for (const allocation of expense.allocations) {
                    const incomeId = allocation.income_id;
                    if (!spendingMap[expense.category_id].byIncome[incomeId]) {
                        spendingMap[expense.category_id].byIncome[incomeId] = { COP: 0, USD: 0 };
                    }
                    spendingMap[expense.category_id].byIncome[incomeId][allocation.currency] += Number(allocation.amount_allocated);
                }
            }
        }

        // Combine budgets with spending and calculate alerts
        const budgetsWithSpending = budgets.map(budget => {
            const data = spendingMap[budget.category_id];
            let spent = 0;

            if (data) {
                const source = budget.income_id ? data.byIncome[budget.income_id] : data.total;

                if (source) {
                    // Sum spending in all currencies, converting to budget.currency
                    for (const [currency, amount] of Object.entries(source)) {
                        if (currency === budget.currency) {
                            spent += amount;
                        } else if (budget.currency === 'COP' && currency === 'USD') {
                            spent += amount * usdToCop;
                        } else if (budget.currency === 'USD' && currency === 'COP') {
                            spent += amount / usdToCop;
                        }
                    }
                }
            }

            const percentage = budget.amount > 0 ? (spent / Number(budget.amount)) * 100 : 0;
            const alert = percentage >= budget.alert_threshold_2 ? 'critical' :
                percentage >= budget.alert_threshold_1 ? 'warning' : null;

            return {
                ...budget,
                spent,
                percentage: Math.round(percentage * 100) / 100,
                remaining: Number(budget.amount) - spent,
                alert
            };
        });

        res.json(budgetsWithSpending);
    } catch (error) {
        next(error);
    }
});

// GET /api/budgets/:id - Get single budget
router.get('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        const data = await prisma.budget.findFirst({
            where: {
                id,
                user_id: req.user.id
            },
            include: {
                category: { select: { id: true, name: true, icon: true, color: true } },
                income: { select: { id: true, name: true } }
            }
        });

        if (!data) {
            return res.status(404).json({ error: 'Budget not found' });
        }

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// POST /api/budgets - Create new budget
router.post('/', [
    body('category_id').isUUID().withMessage('Valid category ID is required'),
    body('amount').isNumeric().withMessage('Amount must be a number'),
    body('currency').isIn(['COP', 'USD']).withMessage('Currency must be COP or USD'),
    body('month').isInt({ min: 1, max: 12 }).withMessage('Month must be between 1 and 12'),
    body('year').isInt({ min: 2020, max: 2100 }).withMessage('Valid year is required'),
    body('income_id').optional({ nullable: true }).isUUID().withMessage('Valid income ID is required')
], async (req, res, next) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const {
            category_id,
            amount,
            currency,
            month,
            year,
            income_id = null,
            alert_threshold_1 = 80,
            alert_threshold_2 = 100
        } = req.body;

        // Check if budget already exists for this category/month/year AND income_id
        const existing = await prisma.budget.findFirst({
            where: {
                user_id: req.user.id,
                category_id,
                month,
                year,
                income_id
            }
        });

        if (existing) {
            return res.status(400).json({
                error: 'Budget already exists for this category, source and month'
            });
        }

        const data = await prisma.budget.create({
            data: {
                category_id,
                amount,
                currency,
                month,
                year,
                income_id,
                alert_threshold_1,
                alert_threshold_2,
                user_id: req.user.id
            },
            include: {
                category: { select: { id: true, name: true, icon: true, color: true } },
                income: { select: { id: true, name: true } }
            }
        });

        res.status(201).json(data);
    } catch (error) {
        next(error);
    }
});

// PUT /api/budgets/:id - Update budget
router.put('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;
        const { amount, alert_threshold_1, alert_threshold_2 } = req.body;

        const updateResult = await prisma.budget.updateMany({
            where: {
                id,
                user_id: req.user.id
            },
            data: {
                amount,
                alert_threshold_1,
                alert_threshold_2
            }
        });

        if (updateResult.count === 0) {
            return res.status(404).json({ error: 'Budget not found' });
        }

        const data = await prisma.budget.findUnique({
            where: { id },
            include: {
                category: { select: { id: true, name: true, icon: true, color: true } },
                income: { select: { id: true, name: true } }
            }
        });

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// DELETE /api/budgets/:id - Delete budget
router.delete('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        const deleteResult = await prisma.budget.deleteMany({
            where: {
                id,
                user_id: req.user.id
            }
        });

        if (deleteResult.count === 0) {
            return res.status(404).json({ error: 'Budget not found' });
        }

        res.status(204).send();
    } catch (error) {
        next(error);
    }
});

export default router;
