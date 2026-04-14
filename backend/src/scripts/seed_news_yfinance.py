import os
import yfinance as yf
import mysql.connector
from datetime import datetime
from dotenv import load_dotenv

# Load environment variables
load_dotenv(dotenv_path=os.path.join(os.path.dirname(__file__), '../../../.env'))

def get_db_connection():
    return mysql.connector.connect(
        host=os.getenv("DB_HOST", "localhost"),
        user=os.getenv("DB_USER", "root"),
        password=os.getenv("DB_PASSWORD", ""),
        database=os.getenv("DB_NAME", "ai_financial_analyzer")
    )

def seed_yfinance_news():
    print("🚀 Bắt đầu lấy tin tức từ yfinance...")
    
    try:
        conn = get_db_connection()
        cursor = conn.cursor(dictionary=True)
        
        # Get all configured assets
        cursor.execute("SELECT asset_id, symbol FROM assets")
        assets = cursor.fetchall()
        
        if not assets:
            print("⚠️ Không tìm thấy mã tài sản nào trong CSDL.")
            return

        total_inserted = 0

        for asset in assets:
            symbol = asset["symbol"]
            asset_id = asset["asset_id"]
            print(f"\n📰 Đang lấy tin cho mã {symbol}...")
            
            ticker = yf.Ticker(symbol)
            news_items = ticker.news
            
            if not news_items:
                print(f"⚠️ Không tìm thấy tin tức cho {symbol}.")
                continue
                
            inserted_for_symbol = 0
            
            for item in news_items:
                title = item.get("title", "")
                summary = item.get("summary", "")
                source_name = item.get("publisher", "")
                link = item.get("link", "")
                
                # Convert providerPublishTime (unix timestamp) to datetime
                pub_time = item.get("providerPublishTime")
                if pub_time:
                    published_date = datetime.fromtimestamp(pub_time).strftime('%Y-%m-%d %H:%M:%S')
                else:
                    published_date = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
                
                # Avoid duplicate insertion using INSERT IGNORE (requires unique constraint, 
                # but since we don't have it natively, let's just insert checking existence roughly or skip)
                # For simplicity, we just insert.
                # In production, we'd add UNIQUE(asset_id, title)
                sql = """
                    INSERT INTO financial_news 
                    (asset_id, title, summary, source_url, source_name, published_date) 
                    VALUES (%s, %s, %s, %s, %s, %s)
                """
                val = (asset_id, title[:500], summary, link[:1000], source_name[:100], published_date)
                
                try:
                    cursor.execute("SELECT 1 FROM financial_news WHERE asset_id = %s AND title = %s", (asset_id, title[:500]))
                    if not cursor.fetchone():
                        cursor.execute(sql, val)
                        inserted_for_symbol += 1
                        total_inserted += 1
                except Exception as e:
                    print(f"Lỗi khi insert tin tức {title[:20]}: {e}")
                    
            conn.commit()
            print(f"✅ Đã thêm mới {inserted_for_symbol} tin tức cho {symbol}.")
            
        print(f"\n🎉 Hoàn tất! Đã thêm tổng cộng {total_inserted} tin tức từ yfinance.")
            
    except Exception as e:
        print(f"❌ Lỗi kết nối hoặc xử lý: {e}")
    finally:
        if 'cursor' in locals() and cursor:
            cursor.close()
        if 'conn' in locals() and conn.is_connected():
            conn.close()

if __name__ == "__main__":
    seed_yfinance_news()
