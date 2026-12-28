# 🌍 RouteGlobe — 무료 3D 여행 경로 애니메이션 스튜디오

**Mult.dev 스타일의 3D 지구본 여행 경로 애니메이션을 무료로 만드는 앱** (웹 + Android APK).
우주 배경 위 3D 위성 지구본, 발광 경로 아크, 국기 + 국가명 배지, `+3668 km` 거리 HUD,
시네마틱 카메라(줌인 → 추적 → 줌아웃), 9:16 / 16:9 영상 녹화까지 전부 무료이고 워터마크가 없습니다.

- 🌐 **웹에서 바로 사용 (설치 불필요)**: https://jobautokr.github.io/routeglobe/
- 📦 **Android APK 다운로드**: https://github.com/jobautokr/jobautokr.github.io/releases/latest
- 📱 **APK 직접 링크**: https://github.com/jobautokr/jobautokr.github.io/releases/download/routeglobe-v1.0.0/RouteGlobe-v1.0.0.apk

## 주요 기능

### 1. 경로 만들기
- **장소 검색** (Nominatim / Photon / Open-Meteo 무료 지오코딩)
- **지도 탭 추가 / 직접 그리기** (지도를 탭해 경유지 추가)
- **문장으로 경로 만들기**: `서울 -> 도쿄 비행기 -> 오사카 기차` 처럼 쓰면 장소를 찾아 경로 자동 생성
- **구글 지도 링크 추가**: 구글 지도 장소 URL의 좌표/이름을 읽어 장소 추가
- **사진 GPS(EXIF) 불러오기**: 사진의 GPS 위치를 시간순으로 배치하고 사진 카드를 표시
- **GPX / KML / GeoJSON**: 트랙·웨이포인트를 경로로 불러오기
- 장소 순서 변경 · 이름 변경 · 삭제 · 장소별 정지 시간 · 실행 취소 · 여러 여행 저장(`localStorage`)

### 2. 이동수단 · 구간 설정
- 15종 아이콘: 비행기 · 종이비행기 · 자동차 · 기차 · 배 · 헬리콥터 · 오토바이 · 캠핑카 · 버스 · 자전거 · 도보 · 열기구 · 로켓 · 선만 · 안 보이기
- 항공은 대권(great-circle) 아크, 자동차/자전거/도보는 **OSRM 실제 도로 경로**
- 구간별: 색상 · 선 두께 · 이동수단 · 시간(초) · 줌 · 피치 · 카메라 모드(Follow / Look / Swing)

### 3. 지도 · 라벨
- 6종 스타일: 위성(Esri World Imagery) · 다크 · 라이트 · 지형 · 클래식 · 에코 (전부 무료·키 불필요)
- 우주 배경 프리셋(우주/미드나잇/오로라/성운/먹색) + 색상 직접 선택 + 별/오로라
- 방문 국가 강조(채우기 + 외곽선) · 국경선 · 강조 색상
- 라벨 모드(Current / Visited / Always) · 겹침 최적화 · 국가 배지(국기+이름) · 도시 이름 · 거리 표시(km / mi / 숨김)

### 4. 스토리 · 위젯 · 음악
- 인트로 / 아웃트로 타이틀 카드 (제목·부제목·표시 시간)
- 맵 위젯: 고정 캡션 · 이모지 스티커 · 사진 카드 · 비콘 · 거리 자
- 배경 음악: 내장 WebAudio 합성 트랙 3종(Skyline / Horizon / Drift) + 내 음악 파일
- 화면 비율: Full · 9:16(릴스/쇼츠) · 16:9(유튜브)

### 5. 재생 · 내보내기
- 타임라인 스크러버 · 재생/일시정지 · 전체 속도 · 시작 줌인 · 끝 줌아웃(전체 프레임)
- **전체 화면 미리보기**(UI를 숨긴 깨끗한 재생)
- **동영상 녹화 저장**: `canvas.captureStream()` + `MediaRecorder` (MP4/WebM, 720p/1080p, 30/60fps)
- PNG 스냅샷 저장

## 저장소 구조
- `routeglobe/` — 빌드된 웹 프로토타입 (GitHub Pages: `/routeglobe/`)
- `routeglobe-app/` — 앱 소스 (Vite + TypeScript + MapLibre GL JS + Capacitor Android)
- `routeglobe-app/build-apk.workflow.yml` — GitHub Actions APK 자동 빌드 워크플로 (아래 안내대로 `.github/workflows/routeglobe-apk.yml`로 복사하면 매 push마다 APK 자동 빌드 & Release)

## APK 자동 빌드(GitHub Actions) 켜기
현재 GitHub 연결 토큰에 `workflows` 권한이 없어 워크플로 파일을 저장소에 자동으로 넣지 못했어요. GitHub 웹에서
`routeglobe-app/build-apk.workflow.yml` 내용을 새 파일 `.github/workflows/routeglobe-apk.yml`로 추가(또는 Pickle GitHub 연결에서 Actions 권한 허용)하면
main에 push할 때마다 `RouteGlobe-v1.0.0.apk`가 자동 빌드되어 Releases에 올라갑니다.
빌드 환경: Node 24 · JDK 21 · Android SDK Platform 37.0 · Build-Tools 37.0.0 (`./gradlew assembleDebug`).

## 기술 스택
- Vite + TypeScript + MapLibre GL JS v6 (`projection: globe`, atmosphere, raster basemaps)
- Canvas 2D 오버레이 레이어(라벨·배지·위젯·타이틀 카드) → 라이브 화면과 녹화 영상이 픽셀 단위로 동일
- exifr (사진 EXIF GPS) · WebAudio (내장 음악) · MediaRecorder (영상)
- Capacitor 9 (Android WebView 래퍼) · GitHub Actions (APK 빌드 + GitHub Pages 배포)

## 로컬 개발
```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # dist/ (base: './')
npx cap sync android

# 웹 결과물을 Pages 폴더로 복사
cp -r dist/. ../routeglobe/
```

## 데이터 출처
지도 타일 © Esri, Maxar, Earthstar Geographics, HERE, Garmin, USGS · 검색/경로 © OpenStreetMap contributors (Nominatim, Photon, OSRM, Open-Meteo) · 국경 데이터 Natural Earth (퍼블릭 도메인) · 국기 flagcdn.com
