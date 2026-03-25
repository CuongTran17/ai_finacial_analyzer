@REM AI Financial Analyzer - Windows Task Scheduler Setup
@REM Chạy file này để cấu hình cron jobs trên Windows

@echo off
echo.
echo Dự án của bạn nằm tại:
echo %cd%
echo.

echo ===== CÔNG VIỆC HÀNG NGÀY (CRON JOBS) =====
echo.
echo Để cấu hình công việc tự động trên Windows, bạn có 2 tùy chọn:
echo.

echo [Tùy chọn 1] Sử dụng Node-Cron (KHUYẾN KHÍCH)
echo - Node-Cron đã được cấu hình trong server
echo - Chỉ cần giữ server chạy 24/7
echo - Công việc sẽ chạy tự động theo lịch
echo.

echo [Tùy chọn 2] Sử dụng Windows Task Scheduler
echo - Mở: Quản lý Công vụ Theo lịch (Task Scheduler)
echo - Chọn: Task Scheduler Library
echo - Create Basic Task để chạy npm run dev
echo - Lặp lại: Hàng ngày lúc 4 chiều chiều
echo.

echo ===== CRON JOB SCHEDULE =====
echo.
echo Công việc 1: Ingestion (Tải dữ liệu)
echo - Thời gian: 4:00 PM EST mỗi ngày
echo - Chức năng: Tải giá cổ phiếu + tin tức
echo.

echo Công việc 2: AI Analysis (Phân tích AI)
echo - Thời gian: 5:00 PM EST mỗi ngày (sau ingestion)
echo - Chức năng: Chạy mô hình AI, tạo quyết định
echo.

echo ===== CÁCH KIỂM TRA LOGS =====
echo.
echo Để xem log của cron jobs:
echo - Mở command prompt
echo - Chạy: npm start
echo - Xem output để xác nhận công việc có chạy
echo.

pause
