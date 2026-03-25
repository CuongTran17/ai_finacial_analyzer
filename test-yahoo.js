const axios = require('axios');

async function testYahoo() {
  try {
    console.log('Testing Yahoo Finance API for AAPL...\n');
    const response = await axios.get(
      'https://query2.finance.yahoo.com/v10/finance/quoteSummary/AAPL?modules=price',
      { timeout: 10000 }
    );
    const data = response.data.quoteSummary.result[0].price;
    
    console.log('✅ Success! Data structure:');
    console.log('  regularMarketPrice:', data.regularMarketPrice);
    console.log('  regularMarketOpen:', data.regularMarketOpen);
    console.log('  regularMarketDayHigh:', data.regularMarketDayHigh);
    console.log('  regularMarketDayLow:', data.regularMarketDayLow);
    console.log('  regularMarketVolume:', data.regularMarketVolume);
  } catch(e) {
    console.error('❌ Error:', e.message);
    if (e.response) {
      console.error('Status:', e.response.status);
      console.error('Data:', e.response.data);
    }
  }
}

testYahoo();
