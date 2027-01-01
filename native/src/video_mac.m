// The movie's picture on the Mac: an OpenGL layer that mpv draws into, placed underneath the see-through page.
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#import <OpenGL/gl3.h>
#import <WebKit/WebKit.h>
#import <AVFoundation/AVFoundation.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#include <dlfcn.h>
#include "render_gl.h"

static void *find_gl(void *unused __attribute__((unused)), const char *name) { return dlsym(RTLD_DEFAULT, name); }

@interface WTLayer : CAOpenGLLayer {
@public
    mpv_render_context *render;
    CGLPixelFormatObj format;
    CGLContextObj context;
    dispatch_queue_t queue;
    BOOL force;
}
- (void)redraw;
@end

static void frame_ready(void *layer) {
    WTLayer *l = (__bridge WTLayer *)layer;
    dispatch_async(l->queue, ^{ [l redraw]; });
}

@implementation WTLayer
- (instancetype)initWithPlayer:(mpv_handle *)mpv {
    if (!(self = [super init])) return nil;
    const CGLPixelFormatAttribute wanted[] = {
        kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)kCGLOGLPVersion_3_2_Core,
        kCGLPFAAccelerated, kCGLPFADoubleBuffer, kCGLPFAAllowOfflineRenderers, kCGLPFASupportsAutomaticGraphicsSwitching, 0 };
    GLint count = 0;
    if (CGLChoosePixelFormat(wanted, &format, &count) || !format || CGLCreateContext(format, NULL, &context)) return nil;
    GLint swap = 1;
    CGLSetParameter(context, kCGLCPSwapInterval, &swap);
    CGLSetCurrentContext(context);
    mpv_opengl_init_params gl = { .get_proc_address = find_gl };
    mpv_render_param params[] = {
        { MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_API_TYPE_OPENGL }, { MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &gl }, { 0 } };
    if (mpv_render_context_create(&render, mpv, params) < 0) return nil;
    queue = dispatch_queue_create("movie picture", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    self.opaque = YES;
    self.backgroundColor = NSColor.blackColor.CGColor;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    self.colorspace = space;
    CGColorSpaceRelease(space);
    mpv_render_context_set_update_callback(render, frame_ready, (__bridge void *)self);
    return self;
}
- (CGLPixelFormatObj)copyCGLPixelFormatForDisplayMask:(uint32_t)mask { return CGLRetainPixelFormat(format); }
- (CGLContextObj)copyCGLContextForPixelFormat:(CGLPixelFormatObj)f { return CGLRetainContext(context); }
- (BOOL)canDrawInCGLContext:(CGLContextObj)c pixelFormat:(CGLPixelFormatObj)f forLayerTime:(CFTimeInterval)t displayTime:(const CVTimeStamp *)ts {
    return force || (mpv_render_context_update(render) & MPV_RENDER_UPDATE_FRAME);
}
- (void)drawInCGLContext:(CGLContextObj)c pixelFormat:(CGLPixelFormatObj)f forLayerTime:(CFTimeInterval)t displayTime:(const CVTimeStamp *)ts {
    force = NO;
    GLint fbo = 0, view[4] = { 0 };
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &fbo);
    glGetIntegerv(GL_VIEWPORT, view);
    mpv_opengl_fbo target = { .fbo = fbo, .w = view[2], .h = view[3] };
    int flip = 1, wait = 0;
    mpv_render_param params[] = {
        { MPV_RENDER_PARAM_OPENGL_FBO, &target }, { MPV_RENDER_PARAM_FLIP_Y, &flip }, { MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &wait }, { 0 } };
    mpv_render_context_render(render, params);
    glFlush();
}
- (void)redraw {
    [self display];
    [CATransaction flush];
    // When the window is covered nothing gets drawn, but mpv still needs each picture taken off its hands.
    CGLLockContext(context);
    CGLSetCurrentContext(context);
    if (mpv_render_context_update(render) & MPV_RENDER_UPDATE_FRAME) {
        int skip = 1;
        mpv_render_param params[] = { { MPV_RENDER_PARAM_SKIP_RENDERING, &skip }, { 0 } };
        mpv_render_context_render(render, params);
    }
    CGLUnlockContext(context);
}
@end

@interface WTView : NSView { @public WTLayer *movie; }
- (void)repaint;
@end
@implementation WTView
- (CALayer *)makeBackingLayer { return movie; }
- (void)setFrameSize:(NSSize)size { [super setFrameSize:size]; [self repaint]; }
- (void)viewDidChangeBackingProperties { movie.contentsScale = self.window.backingScaleFactor ?: 2; [self repaint]; }
- (void)repaint { WTLayer *l = movie; if (l) { l->force = YES; dispatch_async(l->queue, ^{ [l redraw]; }); } }
- (NSView *)hitTest:(NSPoint)p { return nil; }
@end

// Everything below is called from Rust, on the main thread.
void *wt_video_create(mpv_handle *mpv, void *webview) {
    WKWebView *page = (__bridge WKWebView *)webview;
    [page setValue:@NO forKey:@"drawsBackground"];
    page.window.backgroundColor = NSColor.blackColor;
    WTLayer *layer = [[WTLayer alloc] initWithPlayer:mpv];
    if (!layer) return NULL;
    WTView *view = [[WTView alloc] initWithFrame:NSZeroRect];
    view->movie = layer;
    view.wantsLayer = YES;
    view.hidden = YES;
    layer.contentsScale = page.window.backingScaleFactor;
    [page.superview addSubview:view positioned:NSWindowBelow relativeTo:page];
    return (void *)CFBridgingRetain(view);
}

void wt_video_place(void *v, void *webview, double x, double y, double w, double h, bool show) {
    WTView *view = (__bridge WTView *)v;
    NSView *page = (__bridge NSView *)webview;
    view.hidden = !show;
    if (!show) return;
    NSRect box = page.frame;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    view.frame = view.superview.isFlipped ? NSMakeRect(box.origin.x + x, box.origin.y + y, w, h)
                                          : NSMakeRect(box.origin.x + x, NSMaxY(box) - y - h, w, h);
    [CATransaction commit];
}

void wt_video_destroy(void *v) {
    WTView *view = CFBridgingRelease(v);
    WTLayer *layer = view->movie;
    mpv_render_context_set_update_callback(layer->render, NULL, NULL);
    [view removeFromSuperview];
    dispatch_sync(layer->queue, ^{
        CGLLockContext(layer->context);
        CGLSetCurrentContext(layer->context);
        mpv_render_context_free(layer->render);
        CGLUnlockContext(layer->context);
    });
}

void wt_window_buttons(void *webview, bool show) {
    NSWindow *window = ((__bridge NSView *)webview).window;
    if (window.styleMask & NSWindowStyleMaskFullScreen) show = true;
    for (NSWindowButton b = NSWindowCloseButton; b <= NSWindowZoomButton; b++) [window standardWindowButton:b].hidden = !show;
}

void wt_keep_awake(bool on) {
    static IOPMAssertionID id = kIOPMNullAssertionID;
    if (on == (id != kIOPMNullAssertionID)) return;
    if (!on) { IOPMAssertionRelease(id); id = kIOPMNullAssertionID; return; }
    if (IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep, kIOPMAssertionLevelOn, CFSTR("Watch Together"), &id) != kIOReturnSuccess) id = kIOPMNullAssertionID;
}

// Asks for the camera or microphone; answers through `done`.
void wt_allow(bool camera, void *ctx, void (*done)(void *, bool)) {
    [AVCaptureDevice requestAccessForMediaType:camera ? AVMediaTypeVideo : AVMediaTypeAudio completionHandler:^(BOOL ok) { done(ctx, ok); }];
}

#ifdef TESTING
// A pretend camera and microphone.
void wt_pretend_devices(void *webview) {
    WKPreferences *p = ((__bridge WKWebView *)webview).configuration.preferences;
    for (NSString *key in @[ @"mockCaptureDevicesEnabled" ]) @try { [p setValue:@YES forKey:key]; } @catch (id e) { NSLog(@"no %@", key); }
}

// A picture of the app's own window, which needs no screen recording permission.
void wt_photograph(void *webview, const char *path) {
    CGImageRef (*shoot)(CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption) = dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    NSWindow *window = ((__bridge NSView *)webview).window;
    CGImageRef image = shoot ? shoot(CGRectNull, kCGWindowListOptionIncludingWindow, (CGWindowID)window.windowNumber, kCGWindowImageBoundsIgnoreFraming) : NULL;
    if (!image) { NSLog(@"no picture"); return; }
    NSData *png = [[[NSBitmapImageRep alloc] initWithCGImage:image] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    [png writeToFile:@(path) atomically:YES];
    CGImageRelease(image);
}
#endif
