-- Create Database
CREATE DATABASE IF NOT EXISTS ai_financial_analyzer;
USE ai_financial_analyzer;

-- ==================== ASSETS TABLE ====================
CREATE TABLE assets (
    asset_id INT PRIMARY KEY AUTO_INCREMENT,
    symbol VARCHAR(10) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    sector VARCHAR(100),
    industry VARCHAR(100),
    country VARCHAR(50),
    market_cap BIGINT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_symbol (symbol),
    INDEX idx_sector (sector)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==================== DAILY MARKET DATA TABLE ====================
CREATE TABLE daily_market_data (
    data_id INT PRIMARY KEY AUTO_INCREMENT,
    asset_id INT NOT NULL,
    data_date DATE NOT NULL,
    open_price DECIMAL(12, 4) NOT NULL,
    high_price DECIMAL(12, 4) NOT NULL,
    low_price DECIMAL(12, 4) NOT NULL,
    close_price DECIMAL(12, 4) NOT NULL,
    volume BIGINT NOT NULL,
    
    -- Technical Indicators (Calculated)
    sma_50 DECIMAL(12, 4),
    sma_200 DECIMAL(12, 4),
    rsi_14 DECIMAL(5, 2),
    macd DECIMAL(12, 4),
    macd_signal DECIMAL(12, 4),
    macd_histogram DECIMAL(12, 4),
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    
    UNIQUE KEY unique_asset_date (asset_id, data_date),
    FOREIGN KEY (asset_id) REFERENCES assets(asset_id) ON DELETE CASCADE,
    INDEX idx_asset_date (asset_id, data_date),
    INDEX idx_date (data_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==================== FINANCIAL NEWS TABLE ====================
CREATE TABLE financial_news (
    news_id INT PRIMARY KEY AUTO_INCREMENT,
    asset_id INT,
    title VARCHAR(500) NOT NULL,
    summary TEXT,
    source_url VARCHAR(1000),
    source_name VARCHAR(100),
    sentiment_score DECIMAL(3, 2),  -- Range: -1 to +1
    published_date DATETIME NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (asset_id) REFERENCES assets(asset_id) ON DELETE SET NULL,
    INDEX idx_asset_date (asset_id, published_date),
    INDEX idx_published_date (published_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==================== AI INFERENCES TABLE ====================
CREATE TABLE ai_inferences (
    inference_id INT PRIMARY KEY AUTO_INCREMENT,
    asset_id INT NOT NULL,
    prediction_date DATE NOT NULL,
    analysis_window_start DATE NOT NULL,
    analysis_window_end DATE NOT NULL,
    
    -- LLM Data Storage
    llm_model VARCHAR(50),  -- e.g., "gpt-4"
    llm_prompt LONGTEXT,    -- Full prompt sent to LLM
    llm_thinking LONGTEXT,  -- Extracted from <think> tags
    llm_decision LONGTEXT,  -- Raw LLM output
    
    -- Parsed Decision
    final_decision ENUM('Strong Buy', 'Buy', 'Hold', 'Sell', 'Strong Sell'),
    confidence_score DECIMAL(5, 2),  -- 0-100 percentage
    key_factors TEXT,  -- JSON or comma-separated list of reasoning
    
    -- Performance Tracking
    actual_price_next_5d DECIMAL(12, 4),
    actual_price_next_10d DECIMAL(12, 4),
    actual_price_next_20d DECIMAL(12, 4),
    prediction_accuracy DECIMAL(5, 2),  -- % accuracy
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    
    FOREIGN KEY (asset_id) REFERENCES assets(asset_id) ON DELETE CASCADE,
    INDEX idx_asset_prediction_date (asset_id, prediction_date),
    INDEX idx_prediction_date (prediction_date),
    INDEX idx_final_decision (final_decision)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==================== API USAGE LOG TABLE ====================
CREATE TABLE api_usage_logs (
    log_id INT PRIMARY KEY AUTO_INCREMENT,
    endpoint VARCHAR(200),
    method VARCHAR(20),
    status_code INT,
    response_time_ms INT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    INDEX idx_endpoint_date (endpoint, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ==================== SAMPLE DATA ====================
INSERT INTO assets (symbol, name, sector, industry, country) VALUES
('AAPL', 'Apple Inc.', 'Technology', 'Consumer Electronics', 'USA'),
('TSLA', 'Tesla Inc.', 'Consumer Cyclical', 'Automotive', 'USA'),
('MSFT', 'Microsoft Corporation', 'Technology', 'Software', 'USA'),
('GOOGL', 'Alphabet Inc.', 'Communication Services', 'Internet Services', 'USA');

-- Create Index for frequently queried combinations
CREATE INDEX idx_asset_window ON ai_inferences(asset_id, analysis_window_start, analysis_window_end);
CREATE INDEX idx_confidence ON ai_inferences(confidence_score);
