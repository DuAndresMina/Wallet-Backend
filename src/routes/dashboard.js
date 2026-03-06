import { Router } from 'express';
import prisma from '../lib/prisma.js';
import { getLatestRate } from '../services/exchangeRateService.js';

const router = Router();

// GET /api/dashboard - Get dashboard data
router.get('/', async (req, res, next) => {
    try {
        const { use_historical_rate = 'false' } = req.query;
        const useHistorical = use_historical_rate === 'true';

        const now = new Date();
        const currentMonth = now.getMonth() + 1;
        const currentYear = now.getFullYear();
        const monthStart = new Date(currentYear, currentMonth - 1, 1);
        const monthEnd = new Date(currentYear, currentMonth, 0, 23, 59, 59, 999);

        // Get latest exchange rate
        const latestRate = await getLatestRate();
        const usdToCop = Number(latestRate?.usd_to_cop || 4000);

        // Get all incomes for user
        const incomes = await prisma.income.findMany({
            where: { user_id: req.user.id },
            orderBy: { income_date: 'desc' }
        });

        // Calculate total balance
        let totalBalanceCOP = 0;
        let totalBalanceUSD = 0;
        let availableBalanceCOP = 0;
        let availableBalanceUSD = 0;

        for (const income of incomes) {
            const amount = Number(income.amount);
            const available = Number(income.available_balance);

            if (income.currency === 'COP') {
                totalBalanceCOP += amount;
                availableBalanceCOP += available;
            } else {
                // Convert USD to COP
                const rate = useHistorical && income.exchange_rate_at_creation
                    ? Number(income.exchange_rate_at_creation)
                    : usdToCop;

                totalBalanceUSD += amount;
                availableBalanceUSD += available;
                totalBalanceCOP += amount * rate;
                availableBalanceCOP += available * rate;
            }
        }

        // Get expenses for current month
        const monthExpenses = await prisma.expense.findMany({
            where: {
                user_id: req.user.id,
                type: 'expense',
                expense_date: {
                    gte: monthStart,
                    lte: monthEnd
                }
            },
            include: {
                category: { select: { id: true, name: true, icon: true, color: true } }
            }
        });

        // Calculate monthly spending by category
        const spendingByCategory = {};
        let totalMonthSpendingCOP = 0;

        for (const expense of monthExpenses) {
            const categoryName = expense.category?.name || 'Sin categoría';
            const categoryColor = expense.category?.color || '#6b7280';
            const categoryIcon = expense.category?.icon || '💰';

            if (!spendingByCategory[categoryName]) {
                spendingByCategory[categoryName] = {
                    name: categoryName,
                    color: categoryColor,
                    icon: categoryIcon,
                    amount: 0,
                    count: 0
                };
            }

            let amountInCOP = Number(expense.amount);
            if (expense.currency === 'USD') {
                amountInCOP = amountInCOP * usdToCop;
            }

            spendingByCategory[categoryName].amount += amountInCOP;
            spendingByCategory[categoryName].count += 1;
            totalMonthSpendingCOP += amountInCOP;
        }

        // Get current month budgets with alerts
        const budgets = await prisma.budget.findMany({
            where: {
                user_id: req.user.id,
                month: currentMonth,
                year: currentYear
            },
            include: {
                category: { select: { id: true, name: true, icon: true, color: true } }
            }
        });

        // Calculate budget alerts
        const budgetAlerts = budgets.map(budget => {
            const categorySpending = spendingByCategory[budget.category?.name];
            let spentInBudgetCurrency = 0;

            if (categorySpending) {
                if (budget.currency === 'COP') {
                    spentInBudgetCurrency = categorySpending.amount; // amount is already in COP
                } else if (budget.currency === 'USD') {
                    spentInBudgetCurrency = categorySpending.amount / usdToCop;
                }
            }

            const percentage = budget.amount > 0 ? (spentInBudgetCurrency / Number(budget.amount)) * 100 : 0;

            return {
                id: budget.id,
                category: budget.category,
                budget_amount: Number(budget.amount),
                spent: spentInBudgetCurrency,
                currency: budget.currency,
                percentage: Math.round(percentage * 100) / 100,
                remaining: Number(budget.amount) - spentInBudgetCurrency,
                alert: percentage >= budget.alert_threshold_2 ? 'critical' :
                    percentage >= budget.alert_threshold_1 ? 'warning' : null
            };
        }).filter(b => b.alert !== null);

        // Get top 5 incomes with available balance
        const incomesWithBalance = incomes
            .filter(i => Number(i.available_balance) > 0)
            .slice(0, 5)
            .map(income => ({
                ...income,
                amount: Number(income.amount),
                available_balance: Number(income.available_balance),
                exchange_rate_at_creation: income.exchange_rate_at_creation ? Number(income.exchange_rate_at_creation) : null,
                percentage_used: ((Number(income.amount) - Number(income.available_balance)) / Number(income.amount)) * 100
            }));

        // Build response
        res.json({
            balance: {
                total_cop: Math.round(totalBalanceCOP),
                total_usd: Math.round(totalBalanceUSD * 100) / 100,
                available_cop: Math.round(availableBalanceCOP),
                available_usd: Math.round(availableBalanceUSD * 100) / 100,
                using_historical_rate: useHistorical
            },
            exchange_rate: latestRate,
            monthly_spending: {
                total_cop: Math.round(totalMonthSpendingCOP),
                by_category: Object.values(spendingByCategory).sort((a, b) => b.amount - a.amount),
                expense_count: monthExpenses.length
            },
            budget_alerts: budgetAlerts,
            incomes_with_balance: incomesWithBalance,
            meta: {
                current_month: currentMonth,
                current_year: currentYear,
                generated_at: new Date().toISOString()
            }
        });
    } catch (error) {
        next(error);
    }
});

// GET /api/dashboard/monthly-trend - Get spending trend for last N months
router.get('/monthly-trend', async (req, res, next) => {
    try {
        const { months = 6 } = req.query;
        const numMonths = parseInt(months);

        const trends = [];
        const now = new Date();

        // Get latest rate for conversion
        const latestRate = await getLatestRate();
        const usdToCop = Number(latestRate?.usd_to_cop || 4000);

        for (let i = 0; i < numMonths; i++) {
            const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const year = date.getFullYear();
            const month = date.getMonth() + 1;
            const monthStart = new Date(year, month - 1, 1);
            const monthEnd = new Date(year, month, 0, 23, 59, 59, 999);

            const expenses = await prisma.expense.findMany({
                where: {
                    user_id: req.user.id,
                    type: 'expense',
                    expense_date: {
                        gte: monthStart,
                        lte: monthEnd
                    }
                },
                select: { amount: true, currency: true }
            });

            let totalCOP = 0;
            for (const exp of expenses) {
                if (exp.currency === 'COP') {
                    totalCOP += Number(exp.amount);
                } else {
                    totalCOP += Number(exp.amount) * usdToCop;
                }
            }

            trends.unshift({
                month,
                year,
                month_name: date.toLocaleDateString('es-CO', { month: 'short' }),
                total_cop: Math.round(totalCOP),
                expense_count: expenses.length
            });
        }

        res.json(trends);
    } catch (error) {
        next(error);
    }
});

export default router;
