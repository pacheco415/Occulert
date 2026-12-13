#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN
typedef void (^OcculertDirectionHandler)(NSArray<NSDictionary<NSString *, NSString *> *> *forward,
                                        NSArray<NSDictionary<NSString *, NSString *> *> *backward);

// Keep new SDK symbols in the implementation so older SDKs can import this header.
@interface OcculertDirectionCoordinator : NSObject
+ (nullable NSObject *)observeView:(UIView *)view handler:(OcculertDirectionHandler)handler
    NS_SWIFT_NAME(observe(view:handler:));
@end
NS_ASSUME_NONNULL_END
