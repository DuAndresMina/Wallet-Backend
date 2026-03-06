import prisma from '../lib/prisma.js';
import { getLatestRate } from './exchangeRateService.js';

/**
 * Allocate expense to incomes using FIFO (First In, First Out)
 * Allocates to oldest incomes with available balance first
 */
export async function allocateFIFO(userId, expenseId, amount, currency, tx = prisma) {
    // Get incomes with available balance, ordered by date (oldest first)
    const incomes = await tx.income.findMany({
        where: {
            user_id: userId,
            currency: currency,
            available_balance: { gt: 0 }
        },
        orderBy: {
            income_date: 'asc'
        }
    });

    let remainingAmount = amount;
    const allocations = [];

    for (const income of incomes) {
        if (remainingAmount <= 0) break;

        const allocatedAmount = Math.min(remainingAmount, Number(income.available_balance));

        allocations.push({
            expense_id: expenseId,
            income_id: income.id,
            amount_allocated: allocatedAmount,
            currency: currency
        });

        remainingAmount -= allocatedAmount;
    }

    if (remainingAmount > 0) {
        throw new Error(`Insufficient funds. Missing ${remainingAmount} ${currency}`);
    }

    return allocations;
}

/**
 * Create expense allocations and update income balances
 */
export async function createAllocations(allocations, tx = null) {
    const execute = async (client) => {
        // Insert allocations
        await client.expenseAllocation.createMany({
            data: allocations
        });

        const insertedAllocations = await client.expenseAllocation.findMany({
            where: {
                expense_id: { in: allocations.map(a => a.expense_id) }
            }
        });

        let latestRate = null;

        // Update income balances
        for (const allocation of allocations) {
            const income = await client.income.findUnique({
                where: { id: allocation.income_id },
                select: { currency: true, available_balance: true }
            });

            if (!income) throw new Error(`Income ${allocation.income_id} not found`);

            let amountToDeduct = Number(allocation.amount_allocated);

            // Check for currency mismatch
            if (income.currency !== allocation.currency) {
                if (!latestRate) {
                    latestRate = await getLatestRate();
                    if (!latestRate) throw new Error('Cannot perform cross-currency allocation: No exchange rate available.');
                }

                if (allocation.currency === 'COP' && income.currency === 'USD') {
                    amountToDeduct = amountToDeduct / Number(latestRate.usd_to_cop);
                } else if (allocation.currency === 'USD' && income.currency === 'COP') {
                    amountToDeduct = amountToDeduct * Number(latestRate.usd_to_cop);
                }
            }

            // Update balance
            await client.income.update({
                where: { id: allocation.income_id },
                data: {
                    available_balance: {
                        decrement: amountToDeduct
                    }
                }
            });
        }

        return insertedAllocations;
    };

    if (tx) {
        return await execute(tx);
    } else {
        return await prisma.$transaction(async (newTx) => {
            return await execute(newTx);
        });
    }
}

/**
 * Reverse allocations for a refund/correction
 */
export async function reverseAllocations(originalExpenseId, tx = null) {
    console.log(`Reversing allocations for expense: ${originalExpenseId}`);

    const execute = async (client) => {
        // Get original allocations
        const allocations = await client.expenseAllocation.findMany({
            where: { expense_id: originalExpenseId }
        });

        console.log(`Found ${allocations.length} allocations to reverse.`);

        let latestRate = null;

        for (const allocation of allocations) {
            const income = await client.income.findUnique({
                where: { id: allocation.income_id },
                select: { currency: true, available_balance: true }
            });

            if (!income) {
                console.warn(`Income ${allocation.income_id} not found during reversal. Skipping.`);
                continue;
            }

            let amountToRestore = Number(allocation.amount_allocated);

            if (income.currency !== allocation.currency) {
                if (!latestRate) {
                    latestRate = await getLatestRate();
                }

                if (allocation.currency === 'COP' && income.currency === 'USD') {
                    amountToRestore = amountToRestore / Number(latestRate.usd_to_cop);
                } else if (allocation.currency === 'USD' && income.currency === 'COP') {
                    amountToRestore = amountToRestore * Number(latestRate.usd_to_cop);
                }
            }

            await client.income.update({
                where: { id: allocation.income_id },
                data: {
                    available_balance: {
                        increment: amountToRestore
                    }
                }
            });
        }

        return allocations;
    };

    if (tx) {
        return await execute(tx);
    } else {
        return await prisma.$transaction(async (newTx) => {
            return await execute(newTx);
        });
    }
}

/**
 * Get allocations for an expense
 */
export async function getExpenseAllocations(unused, expenseId) {
    const data = await prisma.expenseAllocation.findMany({
        where: { expense_id: expenseId },
        include: {
            income: {
                select: { id: true, name: true, income_date: true }
            }
        }
    });

    return data;
}

/**
 * Get all allocations for an income
 */
export async function getIncomeAllocations(unused, incomeId) {
    const data = await prisma.expenseAllocation.findMany({
        where: { income_id: incomeId },
        include: {
            expense: {
                select: {
                    id: true,
                    amount: true,
                    expense_date: true,
                    category: {
                        select: { name: true }
                    }
                }
            }
        }
    });

    return data;
}

