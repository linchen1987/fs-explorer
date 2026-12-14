// A sibling NSView, deliberately created outside Wry. No Tauri initialization
// scripts, message handlers, custom URL schemes or shared website data store.
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

@interface FSPreview : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, weak) WKWebView *host;
@property(nonatomic, strong) WKWebView *page;
@property(nonatomic, strong) NSURL *entry;
@property(nonatomic, copy) NSString *password;
@property(nonatomic, copy) NSString *identifier;
@property(nonatomic, strong) id keys;
@end

@implementation FSPreview
- (void)send:(NSString *)action {
    NSURL *url = self.page.URL ?: self.entry;
    BOOL local = [self isLocal:url];
    NSDictionary *info = @{
        @"id": self.identifier, @"action": action,
        @"location": local ? (url.path ?: @"/") : (url.host ?: @""),
        @"local": @(local),
        @"back": @(self.page.canGoBack), @"forward": @(self.page.canGoForward)
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:info options:0 error:nil];
    NSString *payload = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    // Only the trusted host receives events, never the website.
    NSString *js = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('fs-explorer:preview',{detail:%@}))", payload];
    [self.host evaluateJavaScript:js completionHandler:nil];
}

- (BOOL)isLocal:(NSURL *)url {
    return [url.scheme isEqual:@"http"] && [url.host isEqual:self.entry.host]
        && [url.port isEqual:self.entry.port];
}

- (void)start {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    self.page = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    self.page.navigationDelegate = self;
    self.page.UIDelegate = self;
    self.page.hidden = YES;
    self.page.allowsBackForwardNavigationGestures = YES;
    [self.host.superview addSubview:self.page positioned:NSWindowAbove relativeTo:self.host];

    __weak FSPreview *weakSelf = self;
    self.keys = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        FSPreview *preview = weakSelf;
        WKWebView *page = preview.page;
        NSResponder *focus = event.window.firstResponder;
        if (!page || page.hidden || event.window != page.window ||
            ![focus isKindOfClass:NSView.class] || ![(NSView *)focus isDescendantOf:page]) return event;
        NSEventModifierFlags flags = event.modifierFlags;
        if (!(flags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) ||
            (flags & NSEventModifierFlagOption)) return event;
        NSString *key = event.charactersIgnoringModifiers.lowercaseString;
        if ((flags & NSEventModifierFlagShift) && [key isEqual:@"v"]) {
            if (!event.isARepeat) [preview send:@"code"];
            return nil;
        }
        if (!(flags & NSEventModifierFlagShift) && [key isEqual:@"r"]) {
            if (!event.isARepeat) [page reloadFromOrigin];
            return nil;
        }
        return event;
    }];
    [self.page loadRequest:[NSURLRequest requestWithURL:self.entry]];
}

- (void)dealloc {
    if (_keys) [NSEvent removeMonitor:_keys];
    [_page stopLoading];
    [_page removeFromSuperview];
}

- (void)setBounds:(NSDictionary *)bounds {
    if (![bounds isKindOfClass:NSDictionary.class] || !self.host.superview) {
        NSResponder *focus = self.page.window.firstResponder;
        if ([focus isKindOfClass:NSView.class] && [(NSView *)focus isDescendantOf:self.page])
            [self.page.window makeFirstResponder:self.host];
        self.page.hidden = YES;
        return;
    }
    NSRect box = self.host.bounds;
    CGFloat scale = box.size.width / MAX(1, [bounds[@"viewport"] doubleValue]);
    NSRect rect = NSMakeRect([bounds[@"x"] doubleValue] * scale, [bounds[@"y"] doubleValue] * scale,
                             [bounds[@"width"] doubleValue] * scale, [bounds[@"height"] doubleValue] * scale);
    if (!self.host.isFlipped) rect.origin.y = NSHeight(box) - NSMaxY(rect);
    rect = NSIntersectionRect(rect, box);
    self.page.frame = [self.host convertRect:rect toView:self.host.superview];
    self.page.hidden = NSIsEmptyRect(rect);
}

- (void)webView:(WKWebView *)view didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
    completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))complete {
    NSURLProtectionSpace *space = challenge.protectionSpace;
    if ([space.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust]) {
        complete(NSURLSessionAuthChallengePerformDefaultHandling, nil);
    } else if (!space.isProxy && [space.protocol isEqual:@"http"] &&
               [space.host isEqual:self.entry.host] && space.port == self.entry.port.integerValue &&
               [space.authenticationMethod isEqual:NSURLAuthenticationMethodHTTPBasic] &&
               [space.realm isEqual:@"Preview"] && !challenge.previousFailureCount) {
        complete(NSURLSessionAuthChallengeUseCredential, [NSURLCredential credentialWithUser:@"preview"
            password:self.password persistence:NSURLCredentialPersistenceForSession]);
    } else {
        complete(NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
    }
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    BOOL web = [url.scheme isEqual:@"https"] || [url.scheme isEqual:@"http"];
    if (!action.targetFrame) {
        // Keep user-initiated target=_blank links inside the same private session.
        decide(WKNavigationActionPolicyCancel);
        if (web && action.navigationType == WKNavigationTypeLinkActivated)
            [view loadRequest:action.request];
        return;
    }
    BOOL embedded = !action.targetFrame.mainFrame && [@[@"about", @"data", @"blob"] containsObject:url.scheme];
    decide(web || embedded ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)view runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))complete {
    complete(nil);
}

- (void)webView:(WKWebView *)view requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
    initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
    decisionHandler:(void (^)(WKPermissionDecision))decide API_AVAILABLE(macos(12.0)) {
    decide(WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    [self send:@"ready"];
}

- (void)webView:(WKWebView *)view didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error.code != NSURLErrorCancelled) [self send:@"failed"];
}

- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self webView:view didFailNavigation:navigation withError:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view {
    [self send:@"failed"];
}
@end

// Called only on the main thread via Tauri's with_webview. Associated ownership
// ensures teardown also happens when the host window is destroyed.
void fs_preview(void *hostPtr, const char *message) {
    static char key;
    WKWebView *host = (__bridge WKWebView *)hostPtr;
    NSData *data = [NSData dataWithBytes:message length:strlen(message)];
    NSDictionary *args = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    NSString *action = args[@"action"];
    FSPreview *preview = objc_getAssociatedObject(host, &key);
    if ([action isEqual:@"open"]) {
        preview = [FSPreview new];
        preview.host = host;
        preview.identifier = args[@"id"];
        preview.entry = [NSURL URLWithString:args[@"url"]];
        preview.password = args[@"password"];
        objc_setAssociatedObject(host, &key, preview, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [preview start];
    } else if (![preview.identifier isEqual:args[@"id"]]) {
        return;
    } else if ([action isEqual:@"close"]) {
        objc_setAssociatedObject(host, &key, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    } else if ([action isEqual:@"layout"]) {
        [preview setBounds:args[@"bounds"]];
    } else if ([action isEqual:@"reload"]) {
        [preview.page reloadFromOrigin];
    } else if ([action isEqual:@"home"]) {
        [preview.page loadRequest:[NSURLRequest requestWithURL:preview.entry]];
    } else if ([action isEqual:@"back"]) {
        [preview.page goBack];
    } else if ([action isEqual:@"forward"]) {
        [preview.page goForward];
    }
}
