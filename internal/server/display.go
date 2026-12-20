package server

import (
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
	"net/http"
	"os"
)

const (
	tinyMapWidth  = 320
	tinyMapHeight = 240
	tinyCenterLat = 45.5017
	tinyCenterLon = -73.64
	tinyZoom      = 9.0
)

func (s *Server) tinyDisplay(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	canvas := image.NewRGBA(image.Rect(0, 0, tinyMapWidth, tinyMapHeight))
	draw.Draw(canvas, canvas.Bounds(), s.loadTinyMap(), image.Point{}, draw.Src)

	aircraft := s.tracker.Snapshot()
	for _, item := range aircraft {
		if item.Latitude == nil || item.Longitude == nil {
			continue
		}
		x, y := projectTiny(*item.Latitude, *item.Longitude)
		if x < -20 || x > tinyMapWidth+20 || y < -20 || y > tinyMapHeight+20 {
			continue
		}
		drawAircraftMarker(canvas, x, y, item.Heading)
	}

	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if err := png.Encode(w, canvas); err != nil {
		http.Error(w, "encode PNG", http.StatusInternalServerError)
	}
}

func (s *Server) loadTinyMap() image.Image {
	s.tinyMapOnce.Do(func() {
		paths := []string{s.config.TinyMapPath}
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
				s.tinyMap = loaded
				return
			}
		}
		s.tinyMap = image.NewUniform(color.RGBA{217, 223, 210, 255})
	})
	if s.tinyMap == nil {
		return image.NewUniform(color.RGBA{217, 223, 210, 255})
	}
	return s.tinyMap
}

func projectTiny(latitude, longitude float64) (float64, float64) {
	centerX, centerY := worldPixel(tinyCenterLat, tinyCenterLon)
	pointX, pointY := worldPixel(latitude, longitude)
	return pointX - centerX + tinyMapWidth/2, pointY - centerY + tinyMapHeight/2
}

func worldPixel(latitude, longitude float64) (float64, float64) {
	scale := 256 * math.Pow(2, tinyZoom)
	x := (longitude + 180) / 360 * scale
	latRadians := latitude * math.Pi / 180
	y := (1 - math.Asinh(math.Tan(latRadians))/math.Pi) / 2 * scale
	return x, y
}

var aircraftOutline = []float64{
	7, 0, 9, 0, 9, 5, 10, 5, 11, 6, 15, 8, 15, 10, 9, 10,
	9, 13, 12, 14, 12, 16, 9, 15, 9, 18, 7, 18, 7, 15,
	4, 16, 4, 14, 7, 13, 7, 10, 2, 11, 2, 9, 6, 7, 6, 5,
}

func drawAircraftMarker(canvas *image.RGBA, centerX, centerY float64, heading *float64) {
	angle := 0.0
	if heading != nil {
		angle = *heading * math.Pi / 180
	}

	const (
		markerSize  = 24
		supersample = 4
	)
	temp := image.NewRGBA(image.Rect(0, 0, markerSize*supersample, markerSize*supersample))
	points := make([]image.Point, 0, len(aircraftOutline)/2)
	for i := 0; i < len(aircraftOutline); i += 2 {
		px := aircraftOutline[i] - 8
		py := aircraftOutline[i+1] - 9
		rx := px*math.Cos(angle) - py*math.Sin(angle)
		ry := px*math.Sin(angle) + py*math.Cos(angle)
		points = append(points, image.Pt(
			int(math.Round((markerSize/2+rx)*supersample)),
			int(math.Round((markerSize/2+ry)*supersample)),
		))
	}
	fillPolygon(temp, points, color.RGBA{255, 252, 229, 255})
	drawPolygonOutline(temp, points, color.RGBA{16, 25, 39, 255}, supersample)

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
