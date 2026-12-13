#import "OcculertDirectionCoordinator.h"
#import <AVKit/AVKit.h>

#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 270100 && !TARGET_OS_MACCATALYST
// Only AVKit descriptor metadata. Device discovery belongs on the probe queue.
API_AVAILABLE(ios(27.1))
static NSArray *describeDirections(NSArray<AVCaptureDeviceDescriptor *> *descriptors, NSDictionary *roles) {
  NSMutableArray *items = [NSMutableArray array];
  for (AVCaptureDeviceDescriptor *descriptor in descriptors) {
    [items addObject:@{@"uniqueID": descriptor.uniqueID, @"deviceType": descriptor.deviceType,
                       @"role": roles[descriptor.deviceType] ?: @"unknown"}];
  }
  return items;
}
#endif

@implementation OcculertDirectionCoordinator
+ (NSObject *)observeView:(UIView *)view handler:(OcculertDirectionHandler)handler {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 270100 && !TARGET_OS_MACCATALYST
  if (@available(iOS 27.1, *)) {
    NSAssert(NSThread.isMainThread, @"Camera direction requires the main thread");
    NSDictionary *roles = @{
      AVCaptureDeviceTypeBuiltInOuterUltraWideCamera: @"outer",
      AVCaptureDeviceTypeBuiltInInnerUltraWideCamera: @"inner",
      AVCaptureDeviceTypeBuiltInWideAngleCamera: @"wide",
      AVCaptureDeviceTypeBuiltInUltraWideCamera: @"ultraWide",
      AVCaptureDeviceTypeBuiltInDualWideCamera: @"dualWide"
    };
    return [[AVCaptureDeviceDirectionCoordinator alloc] initWithView:view
      deviceTypes:roles.allKeys
      changeHandler:^(AVCaptureDeviceDirectionMap *map) {
        handler(describeDirections(map.forwardFacingDeviceDescriptors, roles),
                describeDirections(map.backwardFacingDeviceDescriptors, roles));
      }];
  }
#endif
  return nil;
}
@end
