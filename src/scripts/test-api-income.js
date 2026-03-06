
async function testApi() {
    console.log('Testing API income creation...');

    const incomeData = {
        amount: 650,
        currency: 'USD',
        income_date: '2026-02-02',
        name: 'API Test Income',
        notes: 'Testing API insert',
    };

    try {
        const response = await fetch('http://localhost:3001/api/incomes', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(incomeData)
        });

        const data = await response.json();

        console.log('Status:', response.status);
        console.log('Response:', JSON.stringify(data, null, 2));

    } catch (err) {
        console.error('Fetch error:', err);
    }
}

testApi();
