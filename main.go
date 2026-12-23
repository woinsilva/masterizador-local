package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	maxUpload  = 100 << 20
	peakMargin = 0.15
	maxBoost   = 12
)

type measurements struct {
	Loudness float64 `json:"lufs"`
	Peak     float64 `json:"dbtp"`
}

type report struct {
	Before  measurements `json:"before"`
	After   measurements `json:"after"`
	Gain    float64      `json:"gainDb"`
	Limited bool         `json:"peakLimited"`
}

func main() {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		log.Fatal("FFmpeg não encontrado no PATH")
	}
	mux := http.NewServeMux()
	slot := make(chan struct{}, 1)
	mux.HandleFunc("POST /api/master", func(w http.ResponseWriter, r *http.Request) {
		select {
		case slot <- struct{}{}:
			defer func() { <-slot }()
		default:
			fail(w, http.StatusTooManyRequests, "Já existe uma faixa em processamento.")
			return
		}
		master(w, r, ffmpeg)
	})
	mux.Handle("/", http.FileServer(http.Dir("frontend/dist")))
	server := &http.Server{
		Addr: "127.0.0.1:8765",
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			if r.Host != "127.0.0.1:8765" && r.Host != "localhost:8765" {
				fail(w, http.StatusForbidden, "Endereço local inválido.")
				return
			}
			origin := r.Header.Get("Origin")
			if r.Method == http.MethodPost && origin != "" &&
				origin != "http://127.0.0.1:8765" && origin != "http://localhost:8765" &&
				origin != "http://127.0.0.1:5173" && origin != "http://localhost:5173" {
				fail(w, http.StatusForbidden, "Origem inválida.")
				return
			}
			mux.ServeHTTP(w, r)
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       2 * time.Minute,
		IdleTimeout:       60 * time.Second,
	}
	log.Printf("Masterizador disponível em http://%s", server.Addr)
	log.Fatal(server.ListenAndServe())
}

func master(w http.ResponseWriter, r *http.Request, ffmpeg string) {
	target, targetOK := setting(r.URL.Query().Get("targetLufs"), -14, -24, -9)
	ceiling, ceilingOK := setting(r.URL.Query().Get("ceilingDbtp"), -1, -3, -0.5)
	if !targetOK || !ceilingOK {
		fail(w, http.StatusBadRequest, "Parâmetros de loudness ou pico fora da faixa aceita.")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload+(1<<20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			fail(w, http.StatusRequestEntityTooLarge, "O limite por arquivo é 100 MiB.")
		} else {
			fail(w, http.StatusBadRequest, "Envie o áudio no campo multipart file.")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	src, header, err := r.FormFile("file")
	if err != nil {
		fail(w, http.StatusBadRequest, "Envie um arquivo de áudio.")
		return
	}
	defer src.Close()
	if header.Size > maxUpload {
		fail(w, http.StatusRequestEntityTooLarge, "O limite por arquivo é 100 MiB.")
		return
	}
	format := strings.TrimPrefix(strings.ToLower(filepath.Ext(header.Filename)), ".")
	if format != "wav" && format != "mp3" && format != "flac" {
		fail(w, http.StatusUnsupportedMediaType, "Use um arquivo WAV, MP3 ou FLAC.")
		return
	}
	dir, err := os.MkdirTemp("", "masterizador-")
	if err != nil {
		fail(w, http.StatusInternalServerError, "Não foi possível criar os arquivos temporários.")
		return
	}
	defer os.RemoveAll(dir)
	input := filepath.Join(dir, "original."+format)
	output := filepath.Join(dir, "master.wav")
	if err := save(input, src); err != nil {
		fail(w, http.StatusInternalServerError, "Não foi possível ler o arquivo enviado.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
	defer cancel()
	before, err := measure(ctx, ffmpeg, input, format)
	if err != nil {
		fail(w, http.StatusUnprocessableEntity, "Não foi possível medir a faixa. Verifique se o arquivo contém áudio audível e válido.")
		return
	}
	desired := math.Min(target-before.Loudness, maxBoost)
	peakGain := ceiling - peakMargin - before.Peak
	gain := math.Min(desired, peakGain)
	filter := fmt.Sprintf("volume=%.6fdB:precision=double", gain)
	_, err = run(ctx, ffmpeg, input, format, "-af", filter, "-c:a", "pcm_s24le", "-rf64", "auto", output)
	if err != nil {
		fail(w, http.StatusInternalServerError, "Não foi possível gerar o WAV.")
		return
	}
	after, err := measure(ctx, ffmpeg, output, "wav")
	if err != nil || after.Peak > ceiling {
		fail(w, http.StatusUnprocessableEntity, "Não foi possível validar o pico da faixa processada.")
		return
	}
	data, _ := json.Marshal(report{Before: before, After: after, Gain: gain, Limited: peakGain < desired})
	w.Header().Set("X-Mastering-Report", string(data))
	w.Header().Set("Content-Type", "audio/wav")
	w.Header().Set("Content-Disposition", `attachment; filename="master.wav"`)
	http.ServeFile(w, r, output)
}

func setting(raw string, fallback, low, high float64) (float64, bool) {
	if raw == "" {
		return fallback, true
	}
	value, err := strconv.ParseFloat(raw, 64)
	return value, err == nil && value >= low && value <= high
}

func save(path string, src io.Reader) error {
	file, err := os.Create(path)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(file, src)
	return errors.Join(copyErr, file.Close())
}

func run(ctx context.Context, ffmpeg, path, format string, outputArgs ...string) ([]byte, error) {
	args := []string{"-hide_banner", "-nostdin", "-nostats", "-protocol_whitelist", "file", "-f", format,
		"-i", path, "-map", "0:a:0", "-map_metadata", "-1", "-map_chapters", "-1"}
	cmd := exec.CommandContext(ctx, ffmpeg, append(args, outputArgs...)...)
	return cmd.CombinedOutput()
}

func measure(ctx context.Context, ffmpeg, path, format string) (measurements, error) {
	output, err := run(ctx, ffmpeg, path, format, "-af", "loudnorm=print_format=json", "-f", "null", "-")
	if err != nil {
		return measurements{}, err
	}
	start, end := bytes.LastIndexByte(output, '{'), bytes.LastIndexByte(output, '}')
	if start < 0 || end < start {
		return measurements{}, errors.New("resumo de loudness ausente")
	}
	var raw struct {
		Loudness string `json:"input_i"`
		Peak     string `json:"input_tp"`
	}
	if err := json.Unmarshal(output[start:end+1], &raw); err != nil {
		return measurements{}, err
	}
	loudness, loudnessErr := strconv.ParseFloat(raw.Loudness, 64)
	peak, peakErr := strconv.ParseFloat(raw.Peak, 64)
	if loudnessErr != nil || peakErr != nil || math.IsInf(loudness, 0) || math.IsInf(peak, 0) ||
		math.IsNaN(loudness) || math.IsNaN(peak) {
		return measurements{}, errors.New("medição não finita")
	}
	return measurements{Loudness: loudness, Peak: peak}, nil
}

func fail(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
