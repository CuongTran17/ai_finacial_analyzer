/**
 * Main Application Logic
 */

const API_BASE = 'http://localhost:5000/api';
let currentSymbol = 'AAPL';
let currentAnalysis = null;

/**
 * Initialize Application
 */
async function initApp() {
  console.log('Initializing AI Financial Analyzer...');

  try {
    // Check server health
    const health = await fetch(`${API_BASE}/health`);
    if (!health.ok) throw new Error('Server not responding');

    updateStatus('connected');
    console.log('✓ Connected to server');

    // Load initial data
    await refreshMarketData();
    await loadAnalysis();
    await loadBacktestData();
  } catch (error) {
    console.error('Initialization failed:', error);
    updateStatus('disconnected');
    showAlert('Cannot connect to server. Make sure backend is running on port 5000.', 'error');
  }
}

/**
 * Update connection status indicator
 */
function updateStatus(status) {
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');

  if (status === 'connected') {
    statusDot.className = 'dot online';
    statusText.textContent = 'Online';
  } else if (status === 'disconnected') {
    statusDot.className = 'dot offline';
    statusText.textContent = 'Offline';
  } else if (status === 'analyzing') {
    statusDot.className = 'dot analyzing';
    statusText.textContent = 'Analyzing...';
  }
}

/**
 * Change symbol
 */
async function changeSymbol() {
  currentSymbol = document.getElementById('symbolSelect').value;
  await refreshMarketData();
  await loadAnalysis();
  await loadBacktestData();
}

/**
 * Refresh market data
 */
async function refreshMarketData() {
  try {
    const response = await fetch(`${API_BASE}/market/${currentSymbol}`);
    const data = await response.json();

    if (data.success) {
      const market = data.data;

      // Update display - ensure close_price is a number
      const closePrice = parseFloat(market.close_price);
      if (!isNaN(closePrice)) {
        document.getElementById('currentPrice').textContent = `$${closePrice.toFixed(2)}`;
      } else {
        document.getElementById('currentPrice').textContent = 'N/A';
      }

      const vol = parseInt(market.volume);
      if (!isNaN(vol)) {
        document.getElementById('volume').textContent = formatVolume(vol);
      }

      if (market.rsi_14) {
        const rsi = parseFloat(market.rsi_14);
        if (!isNaN(rsi)) {
          document.getElementById('rsi').textContent = rsi.toFixed(2);
        }
      }

      // Load chart
      await loadChart(currentSymbol);
    }
  } catch (error) {
    console.error('Error refreshing market data:', error);
    showAlert('Failed to load market data', 'error');
  }
}

/**
 * Load latest AI analysis
 */
async function loadAnalysis() {
  try {
    const response = await fetch(`${API_BASE}/analysis/${currentSymbol}`);
    const data = await response.json();

    if (data.success && data.analysis) {
      const analysis = data.analysis;
      currentAnalysis = analysis;

      // Update UI
      updateDecisionBadge(analysis);
      updateThinkingBox(analysis);
      updateFactors(analysis);
    } else {
      clearAnalysis();
    }
  } catch (error) {
    console.error('Error loading analysis:', error);
    clearAnalysis();
  }
}

/**
 * Update decision badge
 */
function updateDecisionBadge(analysis) {
  const badge = document.getElementById('decisionBadge');
  const decisionValue = document.getElementById('decisionValue');
  const confidenceFill = document.getElementById('confidenceFill');
  const confidenceValue = document.getElementById('confidenceValue');

  const decision = analysis.final_decision;
  const confidence = analysis.confidence_score || 0;

  // Set decision color
  badge.className = `decision-badge decision-${decision.toLowerCase().replace(' ', '-')}`;
  decisionValue.textContent = decision;

  // Set confidence
  confidenceFill.style.width = `${confidence}%`;
  confidenceValue.textContent = `${confidence}%`;
}

/**
 * Update thinking box
 */
function updateThinkingBox(analysis) {
  const thinking = analysis.llm_thinking || 'No reasoning available';
  document.getElementById('thinkingContent').innerHTML = `<p>${escapeHtml(thinking)}</p>`;
}

/**
 * Update key factors
 */
function updateFactors(analysis) {
  const factors = analysis.key_factors || 'No factors available';
  const factorsList = document.getElementById('factorsList');

  if (Array.isArray(factors)) {
    factorsList.innerHTML = factors
      .map((f) => `<li>${escapeHtml(f)}</li>`)
      .join('');
  } else {
    const factorItems = factors
      .split(/[\n,]/)
      .filter((f) => f.trim())
      .map((f) => `<li>${escapeHtml(f.trim())}</li>`)
      .join('');
    factorsList.innerHTML = factorItems || '<li>No factors available</li>';
  }
}

/**
 * Clear analysis display
 */
function clearAnalysis() {
  document.getElementById('decisionBadge').className = 'decision-badge';
  document.getElementById('decisionValue').textContent = 'No Data';
  document.getElementById('confidenceFill').style.width = '0%';
  document.getElementById('confidenceValue').textContent = '0%';
  document.getElementById('thinkingContent').innerHTML =
    '<p class="placeholder">No analysis available. Click "Analyze Now" to generate one.</p>';
  document.getElementById('factorsList').innerHTML =
    '<li class="placeholder">No factors available</li>';
}

/**
 * Generate new analysis
 */
async function generateAnalysis() {
  try {
    document.getElementById('analyzeBtn').disabled = true;
    showLoading(true);
    updateStatus('analyzing');

    const response = await fetch(`${API_BASE}/analysis/${currentSymbol}/generate`, {
      method: 'POST',
    });

    const data = await response.json();

    if (data.success) {
      showAlert(`Analysis generated for ${currentSymbol}`, 'success');
      await loadAnalysis();
    } else {
      throw new Error(data.error || 'Analysis generation failed');
    }
  } catch (error) {
    console.error('Error generating analysis:', error);
    showAlert(`Failed to generate analysis: ${error.message}`, 'error');
  } finally {
    showLoading(false);
    updateStatus('connected');
    document.getElementById('analyzeBtn').disabled = false;
  }
}

/**
 * Load backtest data
 */
async function loadBacktestData() {
  try {
    const response = await fetch(`${API_BASE}/backtest/${currentSymbol}`);
    const data = await response.json();

    if (data.success && data.backtest_data) {
      updateBacktestDisplay(data.backtest_data);
    }
  } catch (error) {
    console.error('Error loading backtest data:', error);
  }
}

/**
 * Update backtest display
 */
function updateBacktestDisplay(backtestData) {
  const historyBody = document.getElementById('historyBody');

  if (backtestData.length === 0) {
    historyBody.innerHTML =
      '<tr><td colspan="6" class="placeholder">No backtest data available</td></tr>';
    return;
  }

  historyBody.innerHTML = backtestData
    .slice(0, 20)
    .map((item) => {
      const decision = item.final_decision || '-';
      const confidence = item.confidence_score || 0;
      const priceChange = item.accuracy?.price_change_percent || '-';
      const status = item.accuracy?.prediction_accurate ? '✓ Correct' : '✗ Incorrect';

      return `
        <tr>
          <td>${formatDate(item.prediction_date)}</td>
          <td><span class="decision-tag decision-${decision.toLowerCase().replace(' ', '-')}">${decision}</span></td>
          <td>${confidence}%</td>
          <td>${priceChange}%</td>
          <td>-</td>
          <td>${status}</td>
        </tr>
      `;
    })
    .join('');

  // Calculate summary stats
  const correct = backtestData.filter((d) => d.accuracy?.prediction_accurate).length;
  const winRate = backtestData.length > 0 ? ((correct / backtestData.length) * 100).toFixed(1) : 0;
  const avgConfidence =
    backtestData.reduce((sum, d) => sum + (d.confidence_score || 0), 0) / backtestData.length;

  document.getElementById('totalPredictions').textContent = backtestData.length;
  document.getElementById('winRate').textContent = `${winRate}%`;
  document.getElementById('avgConfidence').textContent = `${avgConfidence.toFixed(1)}%`;
  document.getElementById('accuracy').textContent = `${winRate}%`;
}

/**
 * Utility Functions
 */

function formatVolume(volume) {
  if (volume >= 1e9) return (volume / 1e9).toFixed(2) + 'B';
  if (volume >= 1e6) return (volume / 1e6).toFixed(2) + 'M';
  if (volume >= 1e3) return (volume / 1e3).toFixed(2) + 'K';
  return volume.toString();
}

function formatDate(date) {
  return new Date(date).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: '2-digit',
  });
}

function escapeHtml(text) {
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;',
  };
  return text.replace(/[&<>"']/g, (m) => map[m]);
}

function showLoading(show) {
  document.getElementById('loadingSpinner').style.display = show ? 'flex' : 'none';
}

function showAlert(message, type = 'info') {
  console.log(`[${type.toUpperCase()}] ${message}`);

  // Create alert element if needed
  let alertBox = document.querySelector('.alert-box');
  if (!alertBox) {
    alertBox = document.createElement('div');
    alertBox.className = 'alert-box';
    document.body.appendChild(alertBox);
  }

  alertBox.textContent = message;
  alertBox.className = `alert-box alert-${type}`;
  alertBox.style.display = 'block';

  setTimeout(() => {
    alertBox.style.display = 'none';
  }, 4000);
}

// Fetch real data from Yahoo Finance
async function fetchRealData() {
  try {
    showLoading(true);
    updateStatus('analyzing');
    showAlert('Fetching live data from Yahoo Finance...', 'info');

    const response = await fetch(`${API_BASE}/market/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbols: ['AAPL', 'TSLA', 'MSFT', 'GOOGL'],
      }),
    });

    const result = await response.json();

    if (result.success) {
      showAlert('✓ Live data updated! Refreshing display...', 'success');
      console.log('Real data fetched:', result);

      // Refresh display
      await refreshMarketData();
      await loadAnalysis();
      await loadBacktestData();
    } else {
      showAlert('Failed to fetch data: ' + result.error, 'error');
    }
  } catch (error) {
    console.error('Error fetching real data:', error);
    showAlert('Error: ' + error.message, 'error');
  } finally {
    showLoading(false);
    updateStatus('connected');
  }
}

// Start app when DOM is ready
document.addEventListener('DOMContentLoaded', initApp);
