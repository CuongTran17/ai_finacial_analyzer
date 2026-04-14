/**
 * Main Application Logic
 * Pure Local Architecture: Trading-R1 (Qwen2.5-1.5B Fine-tuned)
 */

const API_BASE = (() => {
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    const host = window.location.hostname;
    const port = window.location.port;

    // Local development: API is expected on port 5000 even if UI runs from Live Server (e.g. 5500).
    if (host === 'localhost' || host === '127.0.0.1') {
      if (port === '5000') return `${window.location.origin}/api`;
      return 'http://localhost:5000/api';
    }

    // Remote/ngrok deployment: use same origin.
    return `${window.location.origin}/api`;
  }
  // Fallback for file:// usage in local manual testing.
  return 'http://localhost:5000/api';
})();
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

    // Load saved Trading-R1 URL
    const savedUrl = localStorage.getItem('colabApiUrl');
    if (savedUrl) {
      document.getElementById('colabUrlInput').value = savedUrl;
      updateModelBadge('Trading-R1');
    } else {
      updateModelBadge('Trading-R1 (Not Connected)');
    }

    // Load initial data
    await refreshMarketData();
    await loadAnalysis({ bustCache: true });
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
 * Update model source badge
 */
function updateModelBadge(source) {
  const badge = document.getElementById('modelBadge');
  const modelName = document.getElementById('modelName');
  modelName.textContent = source || 'Trading-R1';

  badge.className = 'model-badge';
  if (source && (source.toLowerCase().includes('trading') || source.toLowerCase().includes('colab') || source.toLowerCase().includes('qwen'))) {
    badge.classList.add('model-colab');
  } else {
    badge.classList.add('model-colab');
  }
}

/**
 * Render a full analysis payload into the UI
 */
function renderAnalysis(analysis) {
  currentAnalysis = analysis;

  updateDecisionBadge(analysis);
  updateThinkingBox(analysis);
  updateFactors(analysis);

  if (analysis.llm_model || analysis.model_source) {
    updateModelBadge(analysis.llm_model || analysis.model_source);
  }
}

/**
 * Toggle settings panel
 */
function toggleSettings() {
  const panel = document.getElementById('settingsPanel');
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
}

/**
 * Save Colab URL
 */
async function saveColabUrl() {
  const url = document.getElementById('colabUrlInput').value.trim();
  const statusEl = document.getElementById('settingsStatus');

  if (!url) {
    statusEl.textContent = '⚠️ Please enter a URL';
    statusEl.className = 'settings-status error';
    return;
  }

  try {
    statusEl.textContent = '⏳ Testing connection...';
    statusEl.className = 'settings-status';

    // Test the Colab connection
    const response = await fetch(`${url}/health`, {
      headers: { 'ngrok-skip-browser-warning': 'true' },
    });
    const data = await response.json();

    if (data.status === 'ok') {
      // Save to backend
      await fetch(`${API_BASE}/analysis/colab-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });

      localStorage.setItem('colabApiUrl', url);
      statusEl.textContent = `✅ Connected! Model: ${data.model || 'Trading-R1/Qwen2.5-1.5B'}`;
      statusEl.className = 'settings-status success';
      updateModelBadge('Trading-R1');
    } else {
      throw new Error('Health check failed');
    }
  } catch (error) {
    statusEl.textContent = `❌ Cannot connect: ${error.message}`;
    statusEl.className = 'settings-status error';
  }
}

/**
 * Clear Colab URL (use Gemini)
 */
async function clearColabUrl() {
  document.getElementById('colabUrlInput').value = '';
  localStorage.removeItem('colabApiUrl');
  document.getElementById('settingsStatus').textContent = '⚠️ Cleared. Model will not work until a new URL is set.';
  document.getElementById('settingsStatus').className = 'settings-status error';
  updateModelBadge('Trading-R1 (Not Connected)');

  try {
    await fetch(`${API_BASE}/analysis/colab-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: '' }),
    });
  } catch (e) {
    /* ignore */
  }
}

/**
 * Switch analysis tab
 */
function switchTab(tabName) {
  // Remove active from all tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.remove('active');
  });
  document.querySelectorAll('.tab-content').forEach((content) => {
    content.classList.remove('active');
  });

  // Activate selected tab
  document.querySelector(`[data-tab="${tabName}"]`).classList.add('active');
  document.getElementById(`tab-${tabName}`).classList.add('active');
}

/**
 * Change symbol
 */
async function changeSymbol() {
  currentSymbol = document.getElementById('symbolSelect').value;
  await refreshMarketData();
  await loadAnalysis({ bustCache: true });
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

      // Update display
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

      // Derive daily change and 20D volatility from historical closes.
      try {
        const histResponse = await fetch(`${API_BASE}/market/${currentSymbol}/history?days=21`);
        const histPayload = await histResponse.json();
        const rows = Array.isArray(histPayload.data) ? histPayload.data : [];

        const closes = rows
          .map((row) => parseFloat(row.close_price))
          .filter((v) => Number.isFinite(v) && v > 0);

        const priceChangeEl = document.getElementById('priceChange');
        const volEl = document.getElementById('volatility');

        if (closes.length >= 2) {
          const latest = closes[closes.length - 1];
          const prev = closes[closes.length - 2];
          const pct = ((latest - prev) / prev) * 100;

          priceChangeEl.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
          priceChangeEl.style.color = pct >= 0 ? '#10b981' : '#ef4444';
        } else {
          priceChangeEl.textContent = 'N/A';
          priceChangeEl.style.color = '';
        }

        if (closes.length >= 3) {
          const logReturns = [];
          for (let i = 1; i < closes.length; i++) {
            logReturns.push(Math.log(closes[i] / closes[i - 1]));
          }
          const mean = logReturns.reduce((sum, v) => sum + v, 0) / logReturns.length;
          const variance = logReturns.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / logReturns.length;
          const annualizedVol = Math.sqrt(variance) * Math.sqrt(252) * 100;
          volEl.textContent = `${annualizedVol.toFixed(2)}%`;
        } else {
          volEl.textContent = 'N/A';
        }
      } catch (metricError) {
        console.warn('Could not derive price change/volatility:', metricError);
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
async function loadAnalysis(options = {}) {
  try {
    const cacheBuster = options.bustCache ? `?t=${Date.now()}` : '';
    const response = await fetch(`${API_BASE}/analysis/${currentSymbol}${cacheBuster}`, {
      cache: 'no-store',
    });
    const data = await response.json();

    if (data.success && data.analysis) {
      renderAnalysis(data.analysis);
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

  const decision = analysis.final_decision || 'Hold';
  const displayDecision = analysis.display_decision || decision;
  const confidence = analysis.confidence_score || 0;

  // Set decision color
  badge.className = `decision-badge decision-${decision.toLowerCase().replace(' ', '-')}`;
  decisionValue.textContent = displayDecision;

  // Set confidence
  confidenceFill.style.width = `${confidence}%`;
  confidenceValue.textContent = `${confidence}%`;
}

/**
 * Update thinking box with structured XML parsing
 */
function updateThinkingBox(analysis) {
  const thinking = (analysis.llm_thinking || '').trim();
  const rawResponse = (analysis.raw_response || analysis.llm_decision || '').trim();
  const fullSource = [thinking, rawResponse]
    .filter((v, i, arr) => v && arr.indexOf(v) === i)
    .join('\n\n')
    .trim();

  // Accept case-insensitive tags and optional whitespace in tag names.
  const extractTag = (tag) => {
    const re = new RegExp(
      `<\\s*${tag}\\s*>([\\s\\S]*?)(?:<\\s*\\/\\s*${tag}\\s*>|<\\s*[a-zA-Z]|FINAL\\s*DECISION|$)`,
      'i'
    );
    const m = fullSource.match(re);
    return m ? m[1].trim() : '';
  };

  let technical = (analysis.technical_analysis || '').trim() || extractTag('TechnicalAnalysis');
  let fundamentals = (analysis.fundamentals || '').trim() || extractTag('Fundamentals');
  let sentiment = (analysis.news_sentiment || '').trim() || extractTag('NewsSentiment');
  let conclusion = (analysis.conclusion || '').trim() || extractTag('Conclusion');

  // Full tab — always show full thinking
  const cleanThinking = (fullSource || thinking)
    .replace(/<\s*\/?\s*TechnicalAnalysis\s*>/gi, '')
    .replace(/<\s*\/?\s*Fundamentals\s*>/gi, '')
    .replace(/<\s*\/?\s*NewsSentiment\s*>/gi, '')
    .replace(/<\s*\/?\s*Conclusion\s*>/gi, '')
    .trim();

  // Fallback for models that don't output section tags.
  if (!technical && cleanThinking) technical = cleanThinking;
  if (!conclusion && cleanThinking) conclusion = cleanThinking;

  if (!fundamentals && analysis.key_factors) {
    fundamentals = `Key Factors:\n${analysis.key_factors}`;
  }

  const hasStructured = Boolean(technical || fundamentals || sentiment || conclusion);

  document.getElementById('thinkingContent').innerHTML = cleanThinking
    ? `<p>${escapeHtml(cleanThinking).replace(/\n/g, '<br>')}</p>`
    : '<p class="placeholder">No reasoning available</p>';

  // Structured tabs
  document.getElementById('technicalContent').innerHTML = technical
    ? `<p>${escapeHtml(technical).replace(/\n/g, '<br>')}</p>`
    : '<p class="placeholder">No technical analysis available</p>';

  document.getElementById('fundamentalContent').innerHTML = fundamentals
    ? `<p>${escapeHtml(fundamentals).replace(/\n/g, '<br>')}</p>`
    : '<p class="placeholder">No fundamental analysis available</p>';

  document.getElementById('sentimentContent').innerHTML = sentiment
    ? `<p>${escapeHtml(sentiment).replace(/\n/g, '<br>')}</p>`
    : '<p class="placeholder">No sentiment analysis available</p>';

  document.getElementById('conclusionContent').innerHTML = conclusion
    ? `<p>${escapeHtml(conclusion).replace(/\n/g, '<br>')}</p>`
    : '<p class="placeholder">No conclusion available</p>';

  // Reset previous state before re-highlighting.
  document.querySelectorAll('.tab-btn').forEach((btn) => btn.classList.remove('has-content'));

  // Highlight structured tabs if content exists
  if (hasStructured) {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const tab = btn.dataset.tab;
      if (tab === 'technical' && technical) btn.classList.add('has-content');
      else if (tab === 'fundamental' && fundamentals) btn.classList.add('has-content');
      else if (tab === 'sentiment' && sentiment) btn.classList.add('has-content');
      else if (tab === 'conclusion' && conclusion) btn.classList.add('has-content');
    });
  }
}

/**
 * Update key factors
 */
function updateFactors(analysis) {
  const parseFallbackFactors = (text) => {
    if (!text) return [];

    const keyFactorsMatch = text.match(/KEY_FACTORS:\s*([\s\S]*?)(?:\n\s*[A-Z_ ]+:|$)/i);
    const source = keyFactorsMatch ? keyFactorsMatch[1] : text;

    const candidates = source
      .split(/\n|•|\-|\*|;|\.|,/)
      .map((v) => v.trim())
      .filter((v) => v.length > 15 && !/^key_factors\s*:/i.test(v));

    return [...new Set(candidates)].slice(0, 3);
  };

  const rawFactors = analysis.key_factors || analysis.factors || '';
  const factorsList = document.getElementById('factorsList');

  if (Array.isArray(rawFactors) && rawFactors.length) {
    factorsList.innerHTML = rawFactors
      .map((f) => `<li>${escapeHtml(f)}</li>`)
      .join('');
    return;
  }

  if (typeof rawFactors === 'string' && rawFactors.trim()) {
    const factorItems = rawFactors
      .split(/[\n,;]/)
      .filter((f) => f.trim())
      .map((f) => `<li>${escapeHtml(f.trim())}</li>`)
      .join('');
    factorsList.innerHTML = factorItems || '<li>No factors available</li>';
    return;
  }

  const fallback = parseFallbackFactors(
    (analysis.conclusion || '') + '\n' + (analysis.llm_thinking || '')
  );

  factorsList.innerHTML = fallback.length
    ? fallback.map((f) => `<li>${escapeHtml(f)}</li>`).join('')
    : '<li>No factors available</li>';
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
  document.getElementById('technicalContent').innerHTML =
    '<p class="placeholder">Technical analysis will appear here...</p>';
  document.getElementById('fundamentalContent').innerHTML =
    '<p class="placeholder">Fundamental analysis will appear here...</p>';
  document.getElementById('sentimentContent').innerHTML =
    '<p class="placeholder">News sentiment will appear here...</p>';
  document.getElementById('conclusionContent').innerHTML =
    '<p class="placeholder">Conclusion will appear here...</p>';
  document.getElementById('factorsList').innerHTML =
    '<li class="placeholder">No factors available</li>';
}

/**
 * Generate new analysis
 */
async function generateAnalysis() {
  try {
    document.getElementById('analyzeBtn').disabled = true;
    showLoading(true, 'Tracing prompt, evidence, and model reasoning...');
    updateStatus('analyzing');

    const response = await fetch(`${API_BASE}/analysis/${currentSymbol}/generate?force=1`, {
      method: 'POST',
      cache: 'no-store',
    });

    const data = await response.json();

    if (data.success) {
      const source = data.analysis?.model_source || 'AI';
      showAlert(`Analysis generated for ${currentSymbol} via ${source}`, 'success');

      if (data.analysis) {
        renderAnalysis(data.analysis);
      }

      // Refresh from DB in the background so the UI does not stay blocked on a second fetch.
      void loadAnalysis({ bustCache: true }).catch((error) => {
        console.warn('Background analysis refresh failed:', error);
      });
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
    } else {
      updateBacktestDisplay([]);
    }
  } catch (error) {
    console.error('Error loading backtest data:', error);
    updateBacktestDisplay([]);
  }
}

/**
 * Update backtest display
 */
function updateBacktestDisplay(backtestData) {
  const historyBody = document.getElementById('historyBody');

  if (backtestData.length === 0) {
    historyBody.innerHTML =
      '<tr><td colspan="7" class="placeholder">No backtest data available</td></tr>';
    return;
  }

  historyBody.innerHTML = backtestData
    .slice(0, 20)
    .map((item) => {
      const decision = item.final_decision || '-';
      const confidence = item.confidence_score || 0;
      const ret5d = formatBacktestPercent(item.accuracy?.return_5d ?? item.accuracy?.price_change_percent);
      const ret10d = formatBacktestPercent(item.accuracy?.return_10d);
      const status = item.accuracy
        ? item.accuracy.prediction_accurate
          ? '✓ Correct'
          : '✗ Incorrect'
        : 'Pending';
      const model = item.llm_model || 'Trading-R1';
      const modelShort = model.length > 15 ? model.substring(0, 15) + '…' : model;

      return `
        <tr>
          <td>${formatDate(item.prediction_date)}</td>
          <td><span class="model-tag ${model.toLowerCase().includes('colab') ? 'tag-colab' : 'tag-gemini'}">${modelShort}</span></td>
          <td><span class="decision-tag decision-${decision.toLowerCase().replace(' ', '-')}">${decision}</span></td>
          <td>${confidence}%</td>
          <td>${ret5d}</td>
          <td>${ret10d}</td>
          <td>${status}</td>
        </tr>
      `;
    })
    .join('');

  // Calculate summary stats
  const completed = backtestData.filter((d) => d.accuracy).length;
  const correct = backtestData.filter((d) => d.accuracy?.prediction_accurate).length;
  const winRate = completed > 0 ? ((correct / completed) * 100).toFixed(1) : 0;
  const avgConfidence =
    backtestData.reduce((sum, d) => sum + (parseFloat(d.confidence_score) || 0), 0) / backtestData.length;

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

function formatBacktestPercent(value) {
  if (value === null || value === undefined || value === '') return 'N/A';
  const num = parseFloat(value);
  if (!Number.isFinite(num)) return 'N/A';
  return `${num >= 0 ? '+' : ''}${num.toFixed(2)}%`;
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

function showLoading(show, message = 'Analyzing market data...') {
  const spinner = document.getElementById('loadingSpinner');
  const messageEl = spinner.querySelector('p');
  spinner.style.display = show ? 'flex' : 'none';
  if (messageEl) {
    messageEl.textContent = message;
  }
  document.body.classList.toggle('loading-state', show);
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
    showLoading(true, 'Refreshing live market feed...');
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
      await loadAnalysis({ bustCache: true });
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
