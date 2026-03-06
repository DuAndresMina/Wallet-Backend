import supabase from '../lib/supabase.js';

async function testInsert() {
    console.log('Testing income insert...');

    // Minimal data required by schema
    const incomeData = {
        amount: 650,
        currency: 'USD',
        income_date: '2026-02-02',
        name: 'Sueldo Script Test',
        notes: 'Testing script insert',
        available_balance: 650
    };

    console.log('Data to insert:', JSON.stringify(incomeData, null, 2));

    try {
        const { data, error } = await supabase
            .from('incomes')
            .insert(incomeData)
            .select()
            .single();

        if (error) {
            console.error('Error inserting income:', JSON.stringify(error, null, 2));
        } else {
            console.log('Success! Inserted data:', JSON.stringify(data, null, 2));
        }
    } catch (err) {
        console.error('Unexpected error:', err);
    }
}

testInsert().then(() => console.log('Finished test.')).catch(err => console.error('Top level error:', err));
