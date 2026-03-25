/**
 * TradingView Lightweight Charts Integration
 */

let chart = null;
let candlesSeries = null;
let lastPrice = null;

/**
 * Initialize and load chart
 */
async function loadChart(symbol) {
  try {
    // Fetch historical data
    const response = await fetch(`${API_BASE}/market/${symbol}/history?days=100`);
    const data = await response.json();

    if (!data.success || !data.data.length) {
      console.warn('No chart data available');
      return;
    }

    // Format data for candlestick chart
    const candleData = data.data.map((item) => ({
      time: new Date(item.data_date).getTime() / 1000,
      open: parseFloat(item.open_price),
      high: parseFloat(item.high_price),
      low: parseFloat(item.low_price),
      close: parseFloat(item.close_price),
    }));

    // Initialize chart if not exists
    if (!chart) {
      initializeChart();
    }

    // Update candlestick series
    candlesSeries.setData(candleData);

    // Update current price from latest data
    if (candleData.length > 0) {
      const latestCandle = candleData[candleData.length - 1];
      // Ensure close is a number
      if (latestCandle.close) {
        lastPrice = parseFloat(latestCandle.close);
        updateChartLegend(latestCandle);
      }
    }

    // Auto-scale to ensure data is visible
    chart.timeScale().fitContent();

    console.log(`✓ Chart loaded for ${symbol}`);
  } catch (error) {
    console.error('Error loading chart:', error);
  }
}

/**
 * Initialize TradingView Lightweight Charts
 */
function initializeChart() {
  const chartContainer = document.getElementById('chart');

  // Clear previous chart if exists
  if (chart) {
    chart.remove();
    chart = null;
    candlesSeries = null;
  }

  // Create new chart
  const chartOptions = {
    layout: {
      textColor: '#d1d5db',
      background: { type: 'solid', color: '#1f2937' },
    },
    width: chartContainer.clientWidth,
    height: 500,
    timeScale: {
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 20,
    },
    rightPriceScale: {
      autoScale: true,
    },
  };

  chart = LightweightCharts.createChart(chartContainer, chartOptions);

  // Create candlestick series
  candlesSeries = chart.addCandlestickSeries({
    upColor: '#10b981',
    downColor: '#ef4444',
    borderUpColor: '#10b981',
    borderDownColor: '#ef4444',
    wickUpColor: '#10b981',
    wickDownColor: '#ef4444',
  });

  // Add legend
  createChartLegend();

  // Handle window resize
  window.addEventListener('resize', () => {
    chart.applyOptions({
      width: chartContainer.clientWidth,
      height: 500,
    });
    chart.timeScale().fitContent();
  });
}

/**
 * Create chart legend showing current price and volume
 */
function createChartLegend() {
  if (!candlesSeries) return;
  const chartContainer = document.getElementById('chart');
  // Legend will be updated when data is loaded
}

/**
 * Update chart legend with current price data
 */
function updateChartLegend(latestCandle) {
  if (!latestCandle) return;

  const priceElement = document.getElementById('currentPrice');
  if (priceElement) {
    const closePrice = parseFloat(latestCandle.close);
    const openPrice = parseFloat(latestCandle.open);
    
    if (!isNaN(closePrice)) {
      priceElement.textContent = `$${closePrice.toFixed(2)}`;
      
      // Update color based on price movement (close vs open)
      if (closePrice >= openPrice) {
        priceElement.style.color = '#10b981'; // Green for up
      } else {
        priceElement.style.color = '#ef4444'; // Red for down
      }
    } else {
      priceElement.textContent = 'N/A';
    }
  }
}

/**
 * Add technical indicator (SMA) to chart
 */
function addSMAIndicator(period) {
  if (!candlesSeries) return;

  // This would require calculating SMA from the data
  // For now, we'll display it in the info cards instead
  console.log(`SMA ${period} indicator requested`);
}

/**
 * Toggle between different timeframes
 */
function changeTimeframe(timeframe) {
  console.log(`Timeframe changed to ${timeframe}`);
  // Would update the data fetching based on timeframe
}

/**
 * Export chart as image
 */
function exportChart() {
  if (!chart) return;

  try {
    const imageUrl = chart.takeScreenshot();
    console.log('Chart screenshot:', imageUrl);

    // Create download link
    const link = document.createElement('a');
    link.href = imageUrl;
    link.download = `chart-${currentSymbol}-${new Date().toISOString().split('T')[0]}.png`;
    link.click();
  } catch (error) {
    console.error('Error exporting chart:', error);
  }
}

// Initialize chart on page load
document.addEventListener('DOMContentLoaded', () => {
  initializeChart();
});
