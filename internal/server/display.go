package server

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"net/http"
	"os"
	"strconv"
)

const (
	tinyMapWidth  = 320
	tinyMapHeight = 240
	tinyCenterLat = 45.5017
	tinyCenterLon = -73.64
	tinyZoom      = 9.0
)

func (s *Server) tinyPNGDisplay(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	width, height, err := tinyDimensions(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	markerSize, err := tinyMarkerSize(r, width, height)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	canvas := image.NewRGBA(image.Rect(0, 0, width, height))
	drawTinyMap(canvas, s.loadTinyPNGMap())

	aircraft := s.tracker.Snapshot()
	for _, item := range aircraft {
		if item.Latitude == nil || item.Longitude == nil {
			continue
		}
		x, y := projectTinySize(*item.Latitude, *item.Longitude, width, height)
		if x < -20 || x > float64(width)+20 || y < -20 || y > float64(height)+20 {
			continue
		}
		drawAircraftMarkerSize(canvas, x, y, item.Heading, markerSize)
	}

	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if err := png.Encode(w, canvas); err != nil {
		http.Error(w, "encode PNG", http.StatusInternalServerError)
	}
}

func tinyDimensions(r *http.Request) (int, int, error) {
	width, err := parseTinyDimension(r.URL.Query().Get("width"), tinyMapWidth, "width")
	if err != nil {
		return 0, 0, err
	}
	height, err := parseTinyDimension(r.URL.Query().Get("height"), tinyMapHeight, "height")
	if err != nil {
		return 0, 0, err
	}
	return width, height, nil
}

func parseTinyDimension(value string, fallback int, name string) (int, error) {
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed < 1 || parsed > 4096 {
		return 0, fmt.Errorf("%s must be between 1 and 4096", name)
	}
	return parsed, nil
}

func tinyMarkerSize(r *http.Request, width, height int) (int, error) {
	value := r.URL.Query().Get("marker_size")
	if value == "" {
		value = r.URL.Query().Get("chevron_size")
	}
	if value == "" {
		value = r.URL.Query().Get("size")
	}
	if value == "" {
		scale := math.Min(float64(width)/tinyMapWidth, float64(height)/tinyMapHeight)
		return int(math.Max(1, math.Round(24*scale))), nil
	}
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed < 1 || parsed > 128 {
		return 0, fmt.Errorf("marker size must be between 1 and 128")
	}
	return parsed, nil
}

func drawTinyMap(canvas *image.RGBA, source image.Image) {
	dstWidth, dstHeight := canvas.Bounds().Dx(), canvas.Bounds().Dy()
	srcBounds := source.Bounds()
	srcWidth, srcHeight := srcBounds.Dx(), srcBounds.Dy()
	for y := 0; y < dstHeight; y++ {
		srcY := srcBounds.Min.Y + y*srcHeight/dstHeight
		for x := 0; x < dstWidth; x++ {
			srcX := srcBounds.Min.X + x*srcWidth/dstWidth
			canvas.Set(x, y, source.At(srcX, srcY))
		}
	}
}

func (s *Server) loadTinyPNGMap() image.Image {
	s.tinyPNGMapOnce.Do(func() {
		paths := []string{s.config.TinyPNGMapPath}
		paths = append(paths,
			"/usr/share/nginx/html/pixel-maps/montreal-tiny.png",
			"frontend/public/pixel-maps/montreal-tiny.png",
		)
		for _, path := range paths {
			if path == "" {
				continue
			}
			file, err := os.Open(path)
			if err != nil {
				continue
			}
			loaded, _, err := image.Decode(file)
			_ = file.Close()
			if err == nil {
				s.tinyPNGMap = loaded
				return
			}
		}
		s.tinyPNGMap = image.NewUniform(color.RGBA{217, 223, 210, 255})
	})
	if s.tinyPNGMap == nil {
		return image.NewUniform(color.RGBA{217, 223, 210, 255})
	}
	return s.tinyPNGMap
}

func projectTiny(latitude, longitude float64) (float64, float64) {
	centerX, centerY := worldPixel(tinyCenterLat, tinyCenterLon)
	pointX, pointY := worldPixel(latitude, longitude)
	return pointX - centerX + tinyMapWidth/2, pointY - centerY + tinyMapHeight/2
}

func projectTinySize(latitude, longitude float64, width, height int) (float64, float64) {
	x, y := projectTiny(latitude, longitude)
	return x * float64(width) / tinyMapWidth, y * float64(height) / tinyMapHeight
}

func worldPixel(latitude, longitude float64) (float64, float64) {
	scale := 256 * math.Pow(2, tinyZoom)
	x := (longitude + 180) / 360 * scale
	latRadians := latitude * math.Pi / 180
	y := (1 - math.Asinh(math.Tan(latRadians))/math.Pi) / 2 * scale
	return x, y
}

var aircraftChevron = []float64{
	8, 0,
	16, 16,
	8, 12,
	0, 16,
}

func drawAircraftMarker(canvas *image.RGBA, centerX, centerY float64, heading *float64) {
	drawAircraftMarkerSize(canvas, centerX, centerY, heading, 24)
}

func drawAircraftMarkerSize(canvas *image.RGBA, centerX, centerY float64, heading *float64, markerSize int) {
	angle := 0.0
	if heading != nil {
		angle = *heading * math.Pi / 180
	}

	const supersample = 4
	temp := image.NewRGBA(image.Rect(0, 0, markerSize*supersample, markerSize*supersample))
	points := make([]image.Point, 0, len(aircraftChevron)/2)
	for i := 0; i < len(aircraftChevron); i += 2 {
		px := (aircraftChevron[i] - 8) * float64(markerSize) / 16
		py := (aircraftChevron[i+1] - 8) * float64(markerSize) / 16
		rx := px*math.Cos(angle) - py*math.Sin(angle)
		ry := px*math.Sin(angle) + py*math.Cos(angle)
		points = append(points, image.Pt(
			int(math.Round((float64(markerSize)/2+rx)*supersample)),
			int(math.Round((float64(markerSize)/2+ry)*supersample)),
		))
	}
	fillPolygon(temp, points, color.RGBA{255, 140, 0, 255})

	left := int(math.Round(centerX)) - markerSize/2
	top := int(math.Round(centerY)) - markerSize/2
	for oy := 0; oy < markerSize; oy++ {
		for ox := 0; ox < markerSize; ox++ {
			var red, green, blue, alpha int
			for sy := 0; sy < supersample; sy++ {
				for sx := 0; sx < supersample; sx++ {
					pixel := temp.RGBAAt(ox*supersample+sx, oy*supersample+sy)
					red += int(pixel.R)
					green += int(pixel.G)
					blue += int(pixel.B)
					alpha += int(pixel.A)
				}
			}

			targetX, targetY := left+ox, top+oy
			if targetX < 0 || targetX >= canvas.Bounds().Dx() || targetY < 0 || targetY >= canvas.Bounds().Dy() {
				continue
			}

			samples := supersample * supersample
			coverage := alpha / samples
			if coverage == 0 {
				continue
			}
			srcRed := red / samples
			srcGreen := green / samples
			srcBlue := blue / samples
			dst := canvas.RGBAAt(targetX, targetY)
			blend := func(dstValue, srcValue uint32) uint8 {
				return uint8((int(srcValue)*coverage + int(dstValue)*(255-coverage)) / 255)
			}
			canvas.SetRGBA(targetX, targetY, color.RGBA{
				R: blend(uint32(dst.R), uint32(srcRed)),
				G: blend(uint32(dst.G), uint32(srcGreen)),
				B: blend(uint32(dst.B), uint32(srcBlue)),
				A: dst.A,
			})
		}
	}
}

func fillPolygon(canvas *image.RGBA, points []image.Point, fill color.RGBA) {
	if len(points) < 3 {
		return
	}
	minY, maxY := points[0].Y, points[0].Y
	for _, point := range points {
		if point.Y < minY {
			minY = point.Y
		}
		if point.Y > maxY {
			maxY = point.Y
		}
	}
	for y := minY; y <= maxY; y++ {
		var intersections []int
		for i := 0; i < len(points); i++ {
			a, b := points[i], points[(i+1)%len(points)]
			if (a.Y <= y && b.Y > y) || (b.Y <= y && a.Y > y) {
				x := a.X + (y-a.Y)*(b.X-a.X)/(b.Y-a.Y)
				intersections = append(intersections, x)
			}
		}
		for i := 0; i < len(intersections); i++ {
			for j := i + 1; j < len(intersections); j++ {
				if intersections[j] < intersections[i] {
					intersections[i], intersections[j] = intersections[j], intersections[i]
				}
			}
		}
		for i := 0; i+1 < len(intersections); i += 2 {
			for x := intersections[i]; x <= intersections[i+1]; x++ {
				if x >= 0 && x < canvas.Bounds().Dx() && y >= 0 && y < canvas.Bounds().Dy() {
					canvas.SetRGBA(x, y, fill)
				}
			}
		}
	}
}

func drawPolygonOutline(canvas *image.RGBA, points []image.Point, outline color.RGBA, thickness int) {
	for i := 0; i < len(points); i++ {
		drawLine(canvas, points[i], points[(i+1)%len(points)], outline, thickness)
	}
}

func drawLine(canvas *image.RGBA, a, b image.Point, c color.RGBA, thickness int) {
	dx := abs(b.X - a.X)
	dy := -abs(b.Y - a.Y)
	sx, sy := -1, -1
	if a.X < b.X {
		sx = 1
	}
	if a.Y < b.Y {
		sy = 1
	}
	err := dx + dy
	for {
		for oy := -thickness; oy <= thickness; oy++ {
			for ox := -thickness; ox <= thickness; ox++ {
				x, y := a.X+ox, a.Y+oy
				if x >= 0 && x < canvas.Bounds().Dx() && y >= 0 && y < canvas.Bounds().Dy() {
					canvas.SetRGBA(x, y, c)
				}
			}
		}
		if a == b {
			break
		}
		e2 := 2 * err
		if e2 >= dy {
			err += dy
			a.X += sx
		}
		if e2 <= dx {
			err += dx
			a.Y += sy
		}
	}
}

func abs(value int) int {
	if value < 0 {
		return -value
	}
	return value
}
