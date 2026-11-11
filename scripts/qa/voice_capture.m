// Capture ONE process's rendered audio without muting it or changing default devices.
// The callback only copies into preallocated bounded memory. Files are written after stop.
#import <CoreAudio/CoreAudio.h>
#import <CoreAudio/CATapDescription.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <stdatomic.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <signal.h>

static volatile sig_atomic_t interrupted = 0;
static void request_stop(int value) { (void)value; interrupted = 1; }

typedef struct {
    float *samples;
    size_t frames, capacity;
    UInt32 channels;
    _Atomic bool invalid;
} Capture;

static void copy_input(Capture *capture, const AudioBufferList *input) {
    size_t frames = SIZE_MAX;
    UInt32 channels = 0;
    for (UInt32 b = 0; b < input->mNumberBuffers; b++) {
        const AudioBuffer *buffer = &input->mBuffers[b];
        if (!buffer->mData || !buffer->mNumberChannels) return;
        size_t available = buffer->mDataByteSize / (sizeof(float) * buffer->mNumberChannels);
        if (available < frames) frames = available;
        channels += buffer->mNumberChannels;
    }
    if (channels != capture->channels || frames == SIZE_MAX) {
        atomic_store(&capture->invalid, true);
        return;
    }
    size_t room = capture->capacity - capture->frames;
    if (frames > room) frames = room;
    UInt32 channel = 0;
    for (UInt32 b = 0; b < input->mNumberBuffers; b++) {
        const AudioBuffer *buffer = &input->mBuffers[b];
        const float *source = buffer->mData;
        for (size_t f = 0; f < frames; f++) {
            for (UInt32 c = 0; c < buffer->mNumberChannels; c++) {
                float sample = source[f * buffer->mNumberChannels + c];
                if (!isfinite(sample)) { atomic_store(&capture->invalid, true); sample = 0; }
                capture->samples[(capture->frames + f) * channels + channel + c] = sample;
            }
        }
        channel += buffer->mNumberChannels;
    }
    capture->frames += frames;
}

static OSStatus receive_audio(AudioObjectID device, const AudioTimeStamp *now,
    const AudioBufferList *input, const AudioTimeStamp *inputTime,
    AudioBufferList *output, const AudioTimeStamp *outputTime, void *context) {
    (void)device; (void)now; (void)inputTime; (void)output; (void)outputTime;
    if (input) copy_input(context, input);
    return noErr;
}

static void little16(FILE *file, uint16_t value) {
    fputc(value & 255, file); fputc(value >> 8, file);
}
static void little32(FILE *file, uint32_t value) {
    little16(file, value & 65535); little16(file, value >> 16);
}
static bool write_wav(const char *path, Capture *capture, UInt32 rate) {
    int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (fd < 0) return false;
    FILE *file = fdopen(fd, "wb");
    if (!file) { close(fd); return false; }
    uint32_t bytes = (uint32_t)(capture->frames * capture->channels * 2);
    fwrite("RIFF", 1, 4, file); little32(file, bytes + 36); fwrite("WAVEfmt ", 1, 8, file);
    little32(file, 16); little16(file, 1); little16(file, capture->channels);
    little32(file, rate); little32(file, rate * capture->channels * 2);
    little16(file, capture->channels * 2); little16(file, 16);
    fwrite("data", 1, 4, file); little32(file, bytes);
    for (size_t i = 0; i < capture->frames * capture->channels; i++) {
        float sample = fmaxf(-1, fminf(1, capture->samples[i]));
        little16(file, (uint16_t)(int16_t)lrintf(sample * 32767));
    }
    bool ok = !ferror(file);
    return fclose(file) == 0 && ok;
}

static int self_test(void) {
    float storage[8] = {0}, interleaved[] = {.1f,.2f,.3f,.4f};
    Capture capture = {.samples=storage, .capacity=4, .channels=2};
    AudioBufferList input = {.mNumberBuffers=1, .mBuffers={{2,sizeof(interleaved),interleaved}}};
    copy_input(&capture, &input);
    if (capture.frames != 2 || storage[2] != .3f) return 1;
    struct { UInt32 count; AudioBuffer buffers[2]; } planar = {
        2, {{1,2*sizeof(float),interleaved}, {1,2*sizeof(float),interleaved+2}}};
    copy_input(&capture, (AudioBufferList *)&planar);
    if (capture.frames != 4 || storage[5] != .3f || storage[6] != .2f) return 1;
    copy_input(&capture, &input);
    if (capture.frames != 4 || atomic_load(&capture.invalid)) return 1;
    capture.channels = 1;
    copy_input(&capture, &input);
    if (!atomic_load(&capture.invalid)) return 1;
    puts("{\"selfTest\":\"passed\",\"cases\":4}");
    return 0;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1], "--self-test")) return self_test();
        char *pidEnd = NULL, *secondsEnd = NULL;
        long pidValue = argc == 4 ? strtol(argv[1], &pidEnd, 10) : 0;
        long seconds = argc == 4 ? strtol(argv[2], &secondsEnd, 10) : 0;
        if (argc != 4 || !pidEnd || *pidEnd || !secondsEnd || *secondsEnd ||
            pidValue <= 1 || pidValue > INT32_MAX || seconds < 1 || seconds > 45 || argv[3][0] != '/') {
            fprintf(stderr, "Usage: voice_capture PID SECONDS ABSOLUTE_NEW_WAV (1..45 seconds)\n");
            return 2;
        }
        pid_t pid = (pid_t)pidValue;
        AudioObjectID process = 0, tap = 0, aggregate = 0;
        AudioDeviceIOProcID io = NULL;
        AudioStreamBasicDescription format = {0};
        Capture capture = {0};
        CATapDescription *description = nil;
        NSDictionary *config = nil;
        UInt32 size = sizeof(process);
        OSStatus status = noErr;
        bool started = false;
        int result = 1;
        AudioObjectPropertyAddress address = {kAudioHardwarePropertyTranslatePIDToProcessObject,
            kAudioObjectPropertyScopeGlobal,kAudioObjectPropertyElementMain};
        signal(SIGINT, request_stop); signal(SIGTERM, request_stop);
#define CHECK(call) do { status = (call); if (status != noErr) goto cleanup; } while (0)
        CHECK(AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, sizeof(pid), &pid, &size, &process));
        if (!process) { fprintf(stderr, "The selected process has no audio object.\n"); goto cleanup; }
        description = [[CATapDescription alloc] initStereoMixdownOfProcesses:@[@(process)]];
        description.name = @"Baymax voice QA";
        description.privateTap = YES;
        description.muteBehavior = CATapUnmuted;
        CHECK(AudioHardwareCreateProcessTap(description, &tap));
        address.mSelector = kAudioTapPropertyFormat;
        size = sizeof(format);
        CHECK(AudioObjectGetPropertyData(tap, &address, 0, NULL, &size, &format));
        if (format.mFormatID != kAudioFormatLinearPCM || !(format.mFormatFlags & kAudioFormatFlagIsFloat) ||
            format.mBitsPerChannel != 32 || format.mSampleRate < 8000 || format.mSampleRate > 96000 ||
            format.mChannelsPerFrame != 2) {
            fprintf(stderr, "Unsupported tap format. No audio was recorded.\n"); goto cleanup;
        }
        capture.channels = format.mChannelsPerFrame;
        capture.capacity = (size_t)ceil(format.mSampleRate * seconds);
        capture.samples = calloc(capture.capacity * capture.channels, sizeof(float));
        if (!capture.samples) goto cleanup;
        config = @{@kAudioAggregateDeviceNameKey:@"Baymax private QA capture",
            @kAudioAggregateDeviceUIDKey:NSUUID.UUID.UUIDString,
            @kAudioAggregateDeviceIsPrivateKey:@YES, @kAudioAggregateDeviceTapAutoStartKey:@YES,
            @kAudioAggregateDeviceTapListKey:@[@{@kAudioSubTapUIDKey:description.UUID.UUIDString,
                @kAudioSubTapDriftCompensationKey:@YES}]};
        CHECK(AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)config, &aggregate));
        CHECK(AudioDeviceCreateIOProcID(aggregate, receive_audio, &capture, &io));
        CHECK(AudioDeviceStart(aggregate, io));
        started = true;
        printf("{\"recording\":true,\"pid\":%d,\"seconds\":%ld,\"rate\":%.0f}\n", pid, seconds, format.mSampleRate);
        fflush(stdout);
        double deadline = NSProcessInfo.processInfo.systemUptime + seconds;
        while (!interrupted && NSProcessInfo.processInfo.systemUptime < deadline)
            [NSThread sleepForTimeInterval:.05];
        result = interrupted ? 130 : 0;
cleanup:
        if (started) AudioDeviceStop(aggregate, io);
        if (io) AudioDeviceDestroyIOProcID(aggregate, io);
        if (aggregate) AudioHardwareDestroyAggregateDevice(aggregate);
        if (tap) AudioHardwareDestroyProcessTap(tap);
        if (status != noErr) fprintf(stderr, "Core Audio capture failed: %d. Check audio recording permission.\n", status);
        if (result == 0) {
            if (!capture.frames || atomic_load(&capture.invalid) || !write_wav(argv[3], &capture, (UInt32)format.mSampleRate)) {
                fprintf(stderr, "No valid capture was saved.\n"); result = 1;
            } else printf("{\"saved\":true,\"frames\":%zu}\n", capture.frames);
        }
        free(capture.samples);
        return result;
    }
}
