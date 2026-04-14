import os
import requests
import mysql.connector
from datetime import datetime, timedelta
import time
from dotenv import load_dotenv

# Load environment variables
load_dotenv(dotenv_path=os.path.join(os.path.dirname(__file__), '../../../.env'))

FINNHUB_API_KEY = os.getenv("FINNHUB_API_KEY")

def get_db_connection():
    return mysql.connector.connect(
        host=os.getenv("DB_HOST", "localhost"),
        user=os.getenv("DB_USER", "root"),
        password=os.getenv("DB_PASSWORD", ""),
        database=os.getenv("DB_NAME", "ai_financial_analyzer")
    )

def fetch_and_seed_historical_news():
    if not FINNHUB_API_KEY or FINNHUB_API_KEY == "your_finnhub_api_key":
        print("❌ Lỗi: Không tìm thấy FINNHUB_API_KEY hợp lệ trong file .env")
        return

    print("🚀 Bắt đầu lấy tin tức lịch sử từ Finnhub (1 năm qua)...")
    
    try:
        conn = get_db_connection()
        cursor = conn.cursor(dictionary=True, buffered=True)
        
        cursor.execute("SELECT asset_id, symbol FROM assets")
        assets = cursor.fetchall()
        
        if not assets:
            print("⚠️ Không tìm thấy mã tài sản nào.")
            return

        # Tính toán mốc thời gian: Lấy 1 năm quay lui theo từng chunk 30 ngày (Finnhub API limit là nhỏ hơn 1 năm)
        end_date = datetime.now()
        start_date = end_date - timedelta(days=365)
        
        intervals = []
        current = start_date
        while current < end_date:
            next_date = min(current + timedelta(days=30), end_date)
            intervals.append((current.strftime('%Y-%m-%d'), next_date.strftime('%Y-%m-%d')))
            current = next_date

        total_inserted = 0

        for asset in assets:
            symbol = asset["symbol"]
            asset_id = asset["asset_id"]
            print(f"\n📰 Đang lấy tin lịch sử cho mã {symbol}...")
            
            inserted_for_symbol = 0
            
            for from_date, to_date in intervals:
                print(f"  -> Lấy tin từ {from_date} đến {to_date}...")
                url = f"https://finnhub.io/api/v1/company-news?symbol={symbol}&from={from_date}&to={to_date}&token={FINNHUB_API_KEY}"
                
                try:
                    response = requests.get(url)
                    # Limit rate is 60 API calls/minute on free tier (1 API call/sec)
                    time.sleep(1)
                    
                    if response.status_code != 200:
                        print(f"     ⚠️ Lỗi HTTP {response.status_code}: {response.text[:100]}")
                        continue
                        
                    news_items = response.json()
                    if not news_items or not isinstance(news_items, list):
                        continue
                        
                    for item in news_items:
                        title = item.get("headline", "")
                        summary = item.get("summary", "")
                        source_name = item.get("source", "")
                        link = item.get("url", "")
                        
                        pub_time = item.get("datetime")
                        if pub_time:
                            published_date = datetime.fromtimestamp(pub_time).strftime('%Y-%m-%d %H:%M:%S')
                        else:
                            published_date = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
                        
                        sql = """
                            INSERT INTO financial_news 
                            (asset_id, title, summary, source_url, source_name, published_date) 
                            VALUES (%s, %s, %s, %s, %s, %s)
                        """
                        val = (asset_id, title[:500], summary, link[:1000], source_name[:100], published_date)
                        
                        try:
                            # Tránh duplicate data
                            cursor.execute("SELECT 1 FROM financial_news WHERE asset_id = %s AND title = %s", (asset_id, title[:500]))
                            existing = cursor.fetchall()
                            if not existing:
                                cursor.execute(sql, val)
                                inserted_for_symbol += 1
                                total_inserted += 1
                        except Exception as inner_e:
                            pass
                            
                    conn.commit()
                        
                except Exception as e:
                    print(f"     ❌ Lỗi khi lấy API cho {symbol} ({from_date}-{to_date}): {e}")

            print(f"✅ Đã thêm mới {inserted_for_symbol} tin tức lịch sử cho {symbol}.")
            
        print(f"\n🎉 Hoàn tất! Đã thêm tổng cộng {total_inserted} tin tức lịch sử vào cơ sở dữ liệu.")
            
    except Exception as e:
        print(f"❌ Lỗi kết nối hoặc xử lý DB: {e}")
    finally:
        if 'cursor' in locals() and cursor:
            cursor.close()
        if 'conn' in locals() and conn.is_connected():
            conn.close()

if __name__ == "__main__":
    fetch_and_seed_historical_news()
