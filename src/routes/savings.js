import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import prisma from '../lib/prisma.js';
import { getLatestRate } from '../services/exchangeRateService.js';

const router = Router();

// GET /api/savings - List all savings pots
router.get('/', async (req, res, next) => {
    try {
        const data = await prisma.savingsPot.findMany({
            where: {
                user_id: req.user.id
            },
            orderBy: {
                created_at: 'desc'
            }
        });

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// POST /api/savings - Create new savings pot
router.post('/', [
    body('name').notEmpty().withMessage('Name is required'),
    body('currency').isIn(['COP', 'USD']).withMessage('Invalid currency'),
    body('target_amount').optional({ nullable: true }).isNumeric()
], async (req, res, next) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array(), message: 'Error de validación: Verifique los datos.' });
        }

        const { name, currency, target_amount, color, icon } = req.body;

        const data = await prisma.savingsPot.create({
            data: {
                name,
                currency,
                target_amount: target_amount ? parseFloat(target_amount) : null,
                color: color || '#10B981',
                icon: icon || 'piggy-bank',
                user_id: req.user.id,
                current_amount: 0
            }
        });

        res.status(201).json(data);
    } catch (error) {
        next(error);
    }
});

// POST /api/savings/:id/deposit - Deposit money from income
router.post('/:id/deposit', [
    body('income_id').isUUID().withMessage('Income ID is required'),
    body('amount').isNumeric().withMessage('Amount is required')
], async (req, res, next) => {
    try {
        const { id: potId } = req.params;
        const { income_id, amount, notes } = req.body;

        const result = await prisma.$transaction(async (tx) => {
            // 1. Get Pot info
            const pot = await tx.savingsPot.findFirst({
                where: { id: potId, user_id: req.user.id }
            });
            if (!pot) throw new Error('Savings pot not found');

            // 2. Get Income info
            const income = await tx.income.findFirst({
                where: { id: income_id, user_id: req.user.id }
            });
            if (!income) throw new Error('Income source not found');

            let deductAmount = parseFloat(amount);
            let depositAmount = parseFloat(amount);
            let exchangeRate = 1;

            // 3. Handle Currency Conversion
            if (pot.currency !== income.currency) {
                const rate = await getLatestRate();
                if (!rate) throw new Error('No exchange rate available');

                exchangeRate = Number(rate.usd_to_cop);

                if (pot.currency === 'COP' && income.currency === 'USD') {
                    deductAmount = depositAmount / exchangeRate;
                } else if (pot.currency === 'USD' && income.currency === 'COP') {
                    deductAmount = depositAmount * exchangeRate;
                }
            }

            // 4. Check balance
            if (Number(income.available_balance) < deductAmount) {
                throw new Error(`Insufficient funds in income. Need ${deductAmount.toFixed(2)} ${income.currency}`);
            }

            // 5. Deduct from Income
            await tx.income.update({
                where: { id: income_id },
                data: {
                    available_balance: {
                        decrement: deductAmount
                    }
                }
            });

            // 6. Add to Pot
            const updatedPot = await tx.savingsPot.update({
                where: { id: potId },
                data: {
                    current_amount: {
                        increment: depositAmount
                    }
                }
            });

            // 7. Log Transaction
            await tx.savingsTransaction.create({
                data: {
                    pot_id: potId,
                    income_id: income_id,
                    amount: depositAmount,
                    type: 'deposit',
                    exchange_rate: exchangeRate,
                    notes: notes || 'Deposit'
                }
            });

            return updatedPot;
        });

        res.json({ message: 'Deposit successful', new_pot_balance: Number(result.current_amount) });
    } catch (error) {
        if (error.message.includes('Insufficient funds') || error.message.includes('not found')) {
            return res.status(400).json({ error: error.message });
        }
        next(error);
    }
});

// POST /api/savings/:id/withdraw - Withdraw money to income
router.post('/:id/withdraw', [
    body('income_id').isUUID().withMessage('Income ID is required'),
    body('amount').isNumeric().withMessage('Amount is required')
], async (req, res, next) => {
    try {
        const { id: potId } = req.params;
        const { income_id, amount, notes } = req.body;

        const result = await prisma.$transaction(async (tx) => {
            // 1. Get Pot info
            const pot = await tx.savingsPot.findFirst({
                where: { id: potId, user_id: req.user.id }
            });
            if (!pot) throw new Error('Savings pot not found');

            // 2. Get Income info
            const income = await tx.income.findFirst({
                where: { id: income_id, user_id: req.user.id }
            });
            if (!income) throw new Error('Income source not found');

            let withdrawAmount = parseFloat(amount);
            let addAmount = parseFloat(amount);
            let exchangeRate = 1;

            // 3. Check Pot Balance
            if (Number(pot.current_amount) < withdrawAmount) {
                throw new Error('Insufficient funds in savings pot');
            }

            // 4. Handle Currency Conversion
            if (pot.currency !== income.currency) {
                const rate = await getLatestRate();
                if (!rate) throw new Error('No exchange rate available');

                exchangeRate = Number(rate.usd_to_cop);

                if (pot.currency === 'COP' && income.currency === 'USD') {
                    addAmount = withdrawAmount / exchangeRate;
                } else if (pot.currency === 'USD' && income.currency === 'COP') {
                    addAmount = withdrawAmount * exchangeRate;
                }
            }

            // 5. Decrease Pot
            const updatedPot = await tx.savingsPot.update({
                where: { id: potId },
                data: {
                    current_amount: {
                        decrement: withdrawAmount
                    }
                }
            });

            // 6. Increase Income
            await tx.income.update({
                where: { id: income_id },
                data: {
                    available_balance: {
                        increment: addAmount
                    }
                }
            });

            // 7. Log Transaction
            await tx.savingsTransaction.create({
                data: {
                    pot_id: potId,
                    income_id: income_id,
                    amount: withdrawAmount,
                    type: 'withdraw',
                    exchange_rate: exchangeRate,
                    notes: notes || 'Withdrawal'
                }
            });

            return updatedPot;
        });

        res.json({ message: 'Withdrawal successful', new_pot_balance: Number(result.current_amount) });
    } catch (error) {
        if (error.message.includes('Insufficient funds') || error.message.includes('not found')) {
            return res.status(400).json({ error: error.message });
        }
        next(error);
    }
});

// GET /api/savings/:id/transactions - Get all transactions for a pot
router.get('/:id/transactions', async (req, res, next) => {
    try {
        const { id } = req.params;

        // Verify ownership
        const pot = await prisma.savingsPot.findFirst({
            where: { id, user_id: req.user.id }
        });

        if (!pot) {
            return res.status(404).json({ error: 'Savings pot not found' });
        }

        const data = await prisma.savingsTransaction.findMany({
            where: { pot_id: id },
            include: {
                income: { select: { name: true } }
            },
            orderBy: { transaction_date: 'desc' }
        });

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// DELETE /api/savings/:id - Delete a savings pot
router.delete('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        const pot = await prisma.savingsPot.findFirst({
            where: { id, user_id: req.user.id }
        });

        if (!pot) {
            return res.status(404).json({ error: 'Savings pot not found' });
        }

        if (Number(pot.current_amount) > 0) {
            return res.status(400).json({
                error: `No se puede eliminar un ahorro con fondos. Retire los ${pot.current_amount} ${pot.currency} primero.`
            });
        }

        await prisma.savingsPot.delete({
            where: { id }
        });

        res.json({ message: 'Ahorro eliminado correctamente' });
    } catch (error) {
        next(error);
    }
});

export default router;
