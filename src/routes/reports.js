import { Router } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import prisma from '../lib/prisma.js';
import { getLatestRate } from '../services/exchangeRateService.js';

const router = Router();

// GET /api/reports/summary - Get summary report data
router.get('/summary', async (req, res, next) => {
    try {
        const { from, to } = req.query;

        if (!from || !to) {
            return res.status(400).json({ error: 'from and to dates are required' });
        }

        const dateFrom = new Date(from);
        const dateTo = new Date(to);
        dateTo.setHours(23, 59, 59, 999);

        // Get incomes in range
        const incomes = await prisma.income.findMany({
            where: {
                user_id: req.user.id,
                income_date: {
                    gte: dateFrom,
                    lte: dateTo
                }
            },
            orderBy: { income_date: 'asc' }
        });

        // Get expenses in range
        const expenses = await prisma.expense.findMany({
            where: {
                user_id: req.user.id,
                expense_date: {
                    gte: dateFrom,
                    lte: dateTo
                }
            },
            include: {
                category: { select: { name: true, icon: true, color: true } }
            },
            orderBy: { expense_date: 'asc' }
        });

        // Calculate totals
        let totalIncomeCOP = 0;
        let totalExpenseCOP = 0;
        const rate = await getLatestRate();
        const usdToCop = Number(rate?.usd_to_cop || 4000);

        for (const income of incomes) {
            const amount = Number(income.amount);
            if (income.currency === 'COP') {
                totalIncomeCOP += amount;
            } else {
                totalIncomeCOP += amount * usdToCop;
            }
        }

        const expensesByCategory = {};
        for (const expense of expenses) {
            const amount = Number(expense.amount);
            let amountCOP = amount;
            if (expense.currency === 'USD') {
                amountCOP = amount * usdToCop;
            }

            if (expense.type === 'expense') {
                totalExpenseCOP += amountCOP;

                const cat = expense.category?.name || 'Sin categoría';
                if (!expensesByCategory[cat]) {
                    expensesByCategory[cat] = { amount: 0, count: 0 };
                }
                expensesByCategory[cat].amount += amountCOP;
                expensesByCategory[cat].count += 1;
            } else if (expense.type === 'refund') {
                // Refund reduces total expense
                totalExpenseCOP += amountCOP; // amount is already negative for refunds usually
            }
        }

        res.json({
            period: { from, to },
            incomes: {
                total_cop: Math.round(totalIncomeCOP),
                count: incomes.length,
                items: incomes.map(i => ({ ...i, amount: Number(i.amount), available_balance: Number(i.available_balance) }))
            },
            expenses: {
                total_cop: Math.round(totalExpenseCOP),
                count: expenses.filter(e => e.type === 'expense').length,
                refunds_count: expenses.filter(e => e.type === 'refund').length,
                by_category: expensesByCategory,
                items: expenses.map(e => ({ ...e, amount: Number(e.amount) }))
            },
            balance: Math.round(totalIncomeCOP - totalExpenseCOP)
        });
    } catch (error) {
        next(error);
    }
});

// GET /api/reports/excel - Download Excel report
router.get('/excel', async (req, res, next) => {
    try {
        const { from, to } = req.query;

        if (!from || !to) {
            return res.status(400).json({ error: 'from and to dates are required' });
        }

        const dateFrom = new Date(from);
        const dateTo = new Date(to);
        dateTo.setHours(23, 59, 59, 999);

        // Get data
        const incomes = await prisma.income.findMany({
            where: {
                user_id: req.user.id,
                income_date: { gte: dateFrom, lte: dateTo }
            },
            orderBy: { income_date: 'asc' }
        });

        const expenses = await prisma.expense.findMany({
            where: {
                user_id: req.user.id,
                expense_date: { gte: dateFrom, lte: dateTo }
            },
            include: { category: { select: { name: true } } },
            orderBy: { expense_date: 'asc' }
        });

        // Create workbook
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Wallet Personal';
        workbook.created = new Date();

        // Incomes sheet
        const incomesSheet = workbook.addWorksheet('Ingresos');
        incomesSheet.columns = [
            { header: 'Fecha', key: 'income_date', width: 12 },
            { header: 'Nombre', key: 'name', width: 30 },
            { header: 'Monto', key: 'amount', width: 15 },
            { header: 'Moneda', key: 'currency', width: 10 },
            { header: 'Saldo Disponible', key: 'available_balance', width: 18 },
            { header: 'Notas', key: 'notes', width: 40 }
        ];

        const incomeRows = incomes.map(i => ({
            ...i,
            income_date: i.income_date.toISOString().split('T')[0],
            amount: Number(i.amount),
            available_balance: Number(i.available_balance)
        }));
        incomesSheet.addRows(incomeRows);

        // Style header
        incomesSheet.getRow(1).font = { bold: true };
        incomesSheet.getRow(1).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF4F46E5' }
        };
        incomesSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

        // Expenses sheet
        const expensesSheet = workbook.addWorksheet('Gastos');
        expensesSheet.columns = [
            { header: 'Fecha', key: 'expense_date', width: 12 },
            { header: 'Categoría', key: 'category', width: 20 },
            { header: 'Monto', key: 'amount', width: 15 },
            { header: 'Moneda', key: 'currency', width: 10 },
            { header: 'Tipo', key: 'type', width: 12 },
            { header: 'Notas', key: 'notes', width: 40 }
        ];

        const expenseRows = expenses.map(e => ({
            ...e,
            expense_date: e.expense_date.toISOString().split('T')[0],
            category: e.category?.name || 'Sin categoría',
            amount: Number(e.amount)
        }));
        expensesSheet.addRows(expenseRows);

        // Style header
        expensesSheet.getRow(1).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFDC2626' }
        };
        expensesSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

        // Set response headers
        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        );
        res.setHeader(
            'Content-Disposition',
            `attachment; filename=reporte_${from}_${to}.xlsx`
        );

        // Write to response
        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        next(error);
    }
});

// GET /api/reports/pdf - Download PDF report
router.get('/pdf', async (req, res, next) => {
    try {
        const { from, to } = req.query;

        if (!from || !to) {
            return res.status(400).json({ error: 'from and to dates are required' });
        }

        const dateFrom = new Date(from);
        const dateTo = new Date(to);
        dateTo.setHours(23, 59, 59, 999);

        // Get summary data
        const incomes = await prisma.income.findMany({
            where: {
                user_id: req.user.id,
                income_date: { gte: dateFrom, lte: dateTo }
            }
        });

        const expenses = await prisma.expense.findMany({
            where: {
                user_id: req.user.id,
                expense_date: { gte: dateFrom, lte: dateTo }
            },
            include: { category: { select: { name: true } } }
        });

        const rate = await getLatestRate();
        const usdToCop = Number(rate?.usd_to_cop || 4000);

        // Calculate totals
        let totalIncome = 0;
        let totalExpense = 0;

        for (const inc of incomes) {
            const amount = Number(inc.amount);
            totalIncome += inc.currency === 'COP' ? amount : amount * usdToCop;
        }
        for (const exp of expenses) {
            const amount = Number(exp.amount);
            // Handling refund negative logic if necessary, but PDF usually sums amounts
            totalExpense += exp.currency === 'COP' ? amount : amount * usdToCop;
        }

        // Create PDF
        const doc = new PDFDocument({ margin: 50 });

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
            'Content-Disposition',
            `attachment; filename=reporte_${from}_${to}.pdf`
        );

        doc.pipe(res);

        // Title
        doc.fontSize(24).fillColor('#1f2937').text('Reporte Financiero', { align: 'center' });
        doc.moveDown(0.5);
        doc.fontSize(12).fillColor('#6b7280').text(`Período: ${from} a ${to}`, { align: 'center' });
        doc.moveDown(2);

        // Summary box
        doc.rect(50, doc.y, 250, 80).fill('#f0fdf4');
        doc.rect(310, doc.y - 80, 250, 80).fill('#fef2f2');

        doc.fillColor('#166534').fontSize(14).text('Total Ingresos', 60, doc.y - 70);
        doc.fontSize(20).text(`$${totalIncome.toLocaleString('es-CO')} COP`, 60, doc.y + 5);

        doc.fillColor('#991b1b').fontSize(14).text('Total Gastos', 320, doc.y - 35);
        doc.fontSize(20).text(`$${totalExpense.toLocaleString('es-CO')} COP`, 320, doc.y + 5);

        doc.moveDown(5);

        // Balance
        const balance = totalIncome - totalExpense;
        const balanceColor = balance >= 0 ? '#166534' : '#991b1b';
        doc.fillColor(balanceColor).fontSize(18).text(
            `Balance: $${balance.toLocaleString('es-CO')} COP`,
            { align: 'center' }
        );

        doc.moveDown(2);

        // Recent transactions
        doc.fillColor('#1f2937').fontSize(16).text('Últimas Transacciones');
        doc.moveDown(0.5);

        const recentExpenses = expenses.slice(0, 10);
        for (const exp of recentExpenses) {
            const amount = Number(exp.amount);
            const dateStr = exp.expense_date.toISOString().split('T')[0];
            doc.fontSize(10).fillColor('#4b5563')
                .text(`${dateStr} - ${exp.category?.name || 'Sin categoría'}`, { continued: true })
                .fillColor('#1f2937')
                .text(`  $${amount.toLocaleString('es-CO')} ${exp.currency}`, { align: 'right' });
        }

        // Footer
        doc.moveDown(3);
        doc.fontSize(8).fillColor('#9ca3af').text(
            `Generado el ${new Date().toLocaleString('es-CO')} - Wallet Personal Inteligente`,
            { align: 'center' }
        );

        doc.end();
    } catch (error) {
        next(error);
    }
});

export default router;
